import express from "express";
import multer from "multer";
import path from "node:path";
import fs from "node:fs/promises";
import { createReadStream, createWriteStream } from "node:fs";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { pipeline } from "node:stream/promises";

const app=express();
const PORT=process.env.PORT||3000;
const DATA=process.env.DATA_DIR||"/data";
const JOBS=path.join(DATA,"jobs");
const MAX_MB=Number(process.env.MAX_APK_MB||250);
const PASSWORD=process.env.APP_PASSWORD||"";
const AI_KEY=process.env.AI_API_KEY||"";
const AI_URL=(process.env.AI_BASE_URL||"https://api.openai.com/v1").replace(/\/+$/,"");
const AI_MODEL=process.env.AI_MODEL||"gpt-4.1-mini";
await fs.mkdir(JOBS,{recursive:true});
app.use(express.json({limit:"1mb"}));
app.use(express.static("public"));

function auth(req,res,next){
 if(!PASSWORD)return res.status(503).json({error:"Servidor sem APP_PASSWORD. Configure uma senha forte antes de usar."});
 if(req.get("x-app-password")!==PASSWORD)return res.status(401).json({error:"Senha do servidor incorreta."});
 next();
}
function run(cmd,args,opts={}){
 return new Promise((resolve,reject)=>{
  const child=spawn(cmd,args,{...opts,shell:false});
  let out="",err="";child.stdout?.on("data",d=>out+=d.toString());child.stderr?.on("data",d=>err+=d.toString());
  const timer=setTimeout(()=>child.kill("SIGKILL"),opts.timeout||240000);
  child.on("error",e=>{clearTimeout(timer);reject(e)});
  child.on("close",code=>{clearTimeout(timer);if(code===0)resolve({out,err});else reject(new Error(`${cmd} terminou com código ${code}: ${(err||out).slice(-2500)}`))});
 });
}
async function readJob(id){
 if(!/^[a-f0-9-]{36}$/.test(id))throw new Error("ID de projeto inválido.");
 const dir=path.join(JOBS,id);const meta=JSON.parse(await fs.readFile(path.join(dir,"job.json"),"utf8"));return {dir,meta};
}
async function saveJob(dir,meta){await fs.writeFile(path.join(dir,"job.json"),JSON.stringify(meta,null,2));}
async function walk(dir,base=dir,arr=[]){
 for(const ent of await fs.readdir(dir,{withFileTypes:true})){
  const full=path.join(dir,ent.name);if(ent.isSymbolicLink())continue;
  if(ent.isDirectory()){if(["original","build","dist"].includes(ent.name))continue;await walk(full,base,arr)}
  else if(ent.isFile()){
   const rel=path.relative(base,full).split(path.sep).join("/");
   if(/\.(xml|smali|txt|json|properties|html|js|css|cfg|ini|pro|kt|java)$/i.test(rel))arr.push({path:rel,full});
  }
 }return arr;
}
function safeProjectPath(root,rel){
 if(typeof rel!=="string"||rel.length>400||rel.startsWith("/")||rel.includes("\\")||rel.split("/").some(x=>!x||x==="."||x===".."))throw new Error("Caminho de arquivo inválido.");
 const p=path.resolve(root,rel);if(!p.startsWith(path.resolve(root)+path.sep))throw new Error("Caminho fora do projeto.");return p;
}
async function aiJson(system,user){
 if(!AI_KEY)throw new Error("IA não configurada. Defina AI_API_KEY no servidor.");
 const response=await fetch(AI_URL+"/chat/completions",{method:"POST",headers:{"Authorization":`Bearer ${AI_KEY}`,"Content-Type":"application/json"},body:JSON.stringify({model:AI_MODEL,temperature:0,response_format:{type:"json_object"},messages:[{role:"system",content:system},{role:"user",content:user}]})});
 const raw=await response.text();if(!response.ok)throw new Error("Falha no serviço de IA: "+raw.slice(0,1200));
 const data=JSON.parse(raw);const content=data.choices?.[0]?.message?.content;if(!content)throw new Error("A IA não retornou conteúdo.");
 return JSON.parse(content);
}
const upload=multer({dest:path.join(DATA,"incoming"),limits:{fileSize:MAX_MB*1024*1024,files:1},fileFilter:(req,file,cb)=>cb(null,path.extname(file.originalname).toLowerCase()===".apk")});
await fs.mkdir(path.join(DATA,"incoming"),{recursive:true});

app.get("/api/health",auth,async(req,res)=>{
 const check=async(cmd)=>{try{await run(cmd,["--version"],{timeout:8000});return true}catch{return false}};
 res.json({ok:true,tools:{apktool:await check("apktool"),keytool:await check("keytool"),zipalign:await check("zipalign"),apksigner:await check("apksigner")},aiConfigured:!!AI_KEY});
});
app.post("/api/jobs",auth,upload.single("apk"),async(req,res)=>{
 let temp=req.file?.path;if(!temp)return res.status(400).json({error:"Envie um arquivo .apk."});
 const id=randomUUID(),dir=path.join(JOBS,id),project=path.join(dir,"project");
 try{
  const fd=await fs.open(temp,"r");const sig=Buffer.alloc(4);await fd.read(sig,0,4,0);await fd.close();
  if(!(sig[0]===0x50&&sig[1]===0x4b)){await fs.rm(temp,{force:true});return res.status(400).json({error:"O arquivo não parece ser um APK/ZIP válido."})}
  await fs.mkdir(project,{recursive:true});const original=path.join(dir,"original.apk");await fs.rename(temp,original);
  const meta={id,originalName:path.basename(req.file.originalname),size:req.file.size,status:"decoding",createdAt:new Date().toISOString(),applied:false};
  await saveJob(dir,meta);
  try{await run("apktool",["d","-f",original,"-o",project],{timeout:300000});meta.status="decoded";meta.message="APK descompilado. Revise os arquivos e prepare uma proposta.";await saveJob(dir,meta)}
  catch(e){meta.status="decode_failed";meta.message=e.message;await saveJob(dir,meta);return res.status(422).json({jobId:id,status:meta.status,message:meta.message})}
  res.json({jobId:id,status:meta.status,message:meta.message});
 }catch(e){if(temp)await fs.rm(temp,{force:true}).catch(()=>{});res.status(500).json({error:e.message})}
});
app.post("/api/jobs/:id/proposals",auth,async(req,res)=>{
 try{
  const {dir,meta}=await readJob(req.params.id);if(meta.status!=="decoded"&&meta.status!=="built")return res.status(409).json({error:"O APK precisa ser descompilado antes."});
  const request=String(req.body?.request||"").trim();if(request.length<5||request.length>1500)return res.status(400).json({error:"Pedido deve ter entre 5 e 1500 caracteres."});
  const files=(await walk(path.join(dir,"project"))).slice(0,180);
  let total=0;const context=[];
  for(const f of files){const st=await fs.stat(f.full);if(st.size>60000||total+st.size>500000)continue;const content=await fs.readFile(f.full,"utf8");if(content.includes("\u0000"))continue;total+=st.size;context.push({path:f.path,content})}
  const system=`Você é um assistente de manutenção de software Android. Responda SOMENTE JSON válido com chaves summary, clarification, patches. O usuário só autorizou esta mudança: ${request}
REGRAS OBRIGATÓRIAS:
- Não faça refatoração, limpeza, formatação, melhorias extras nem alterações preventivas.
- Edite somente o mínimo indispensável para o pedido explícito.
- patches é uma lista de {path, oldText, newText}; oldText deve ser trecho EXATO copiado do arquivo e ocorrer exatamente uma vez. newText deve substituir somente esse trecho.
- Nunca invente caminho, trecho ou conteúdo. Use somente os arquivos fornecidos.
- Se não houver alvo inequívoco, se precisar editar arquivo não fornecido, ou se não conseguir preservar o resto, patches=[] e explique em clarification.
- Não altere manifesto, permissões, autenticação, anúncios, pagamento, licença, segurança ou integridade para contornar controles. Não remova proteções nem introduza comportamento oculto.
- Não alegue que a mudança está feita. Não inclua markdown.
Formato: {"summary":"...","clarification":"...","patches":[{"path":"...","oldText":"...","newText":"..."}]}`;
  const result=await aiJson(system,JSON.stringify({request,files:context}));
  if(!Array.isArray(result.patches)||result.patches.length>8)throw new Error("Formato de proposta inválido ou alterações demais.");
  const checked=[];
  for(const p of result.patches){
   const full=safeProjectPath(path.join(dir,"project"),p.path);
   const oldText=String(p.oldText??""),newText=String(p.newText??"");
   if(!oldText||oldText.length>12000||newText.length>12000||oldText===newText)throw new Error("A IA produziu uma substituição inválida.");
   const current=await fs.readFile(full,"utf8");const occurrences=current.split(oldText).length-1;
   if(occurrences!==1)throw new Error(`Trecho não é único em ${p.path}; proposta bloqueada para evitar alteração errada.`);
   checked.push({path:p.path,oldText,newText});
  }
  const proposalId=randomUUID();const proposal={proposalId,request,summary:String(result.summary||""),clarification:String(result.clarification||""),patches:checked,createdAt:new Date().toISOString(),applied:false};
  await fs.writeFile(path.join(dir,`proposal-${proposalId}.json`),JSON.stringify(proposal,null,2));
  const diff=checked.map(p=>`--- ${p.path}\n- ${p.oldText}\n+ ${p.newText}`).join("\n\n");
  res.json({proposalId,summary:proposal.summary+(proposal.clarification?"\n\nEsclarecimento: "+proposal.clarification:""),diff,canApply:checked.length>0&&!!proposalId});
 }catch(e){res.status(500).json({error:e.message})}
});
app.post("/api/jobs/:id/proposals/:pid/apply",auth,async(req,res)=>{
 try{
  const {dir,meta}=await readJob(req.params.id),file=path.join(dir,`proposal-${req.params.pid}.json`);
  const p=JSON.parse(await fs.readFile(file,"utf8"));if(p.applied)throw new Error("Esta proposta já foi aplicada.");
  const project=path.join(dir,"project");
  // Validate every target before writing any file.
  const changes=[];
  for(const patch of p.patches){const full=safeProjectPath(project,patch.path),current=await fs.readFile(full,"utf8");if(current.split(patch.oldText).length-1!==1)throw new Error(`O arquivo ${patch.path} mudou desde a proposta. Nada foi aplicado.`);changes.push({full,current,patch})}
  for(const c of changes){await fs.writeFile(c.full,c.current.replace(c.patch.oldText,c.patch.newText),"utf8")}
  p.applied=true;await fs.writeFile(file,JSON.stringify(p,null,2));meta.applied=true;meta.status="modified";await saveJob(dir,meta);
  res.json({ok:true,message:`Aplicadas ${changes.length} substituição(ões) nos arquivos propostos. Nenhum outro arquivo foi escrito.`});
 }catch(e){res.status(400).json({error:e.message})}
});
app.post("/api/jobs/:id/build",auth,async(req,res)=>{
 try{
  const {dir,meta}=await readJob(req.params.id);if(!meta.applied)return res.status(409).json({error:"Aprove uma proposta antes de reconstruir."});
  const project=path.join(dir,"project"),out=path.join(dir,"build"),unsigned=path.join(out,"unsigned.apk"),aligned=path.join(out,"aligned.apk"),signed=path.join(out,"maurxh-modified.apk");
  await fs.mkdir(out,{recursive:true});
  await run("apktool",["b",project,"-o",unsigned],{timeout:300000});
  const ks=path.join(dir,"signing.keystore");
  try{await fs.access(ks)}catch{await run("keytool",["-genkeypair","-v","-keystore",ks,"-storepass","changeit","-keypass","changeit","-alias","maurxh","-keyalg","RSA","-keysize","2048","-validity","10000","-dname","CN=MAURXH APK AI,OU=Local,O=MAURXH,L=Unknown,ST=Unknown,C=BR"],{timeout:30000})}
  await run("zipalign",["-f","-p","4",unsigned,aligned],{timeout:60000});
  await run("apksigner",["sign","--ks",ks,"--ks-pass","pass:changeit","--key-pass","pass:changeit","--out",signed,aligned],{timeout:60000});
  await run("apksigner",["verify","--verbose",signed],{timeout:30000});
  meta.status="built";meta.output="build/maurxh-modified.apk";await saveJob(dir,meta);
  res.json({ok:true,message:"APK reconstruído e assinatura verificada. A assinatura é nova; pode ser necessário desinstalar a versão original antes de instalar esta.",downloadUrl:`/api/jobs/${meta.id}/download`});
 }catch(e){res.status(500).json({error:"Falha ao reconstruir: "+e.message})}
});
app.get("/api/jobs/:id/download",auth,async(req,res)=>{
 try{const {dir,meta}=await readJob(req.params.id);if(meta.status!=="built")return res.status(409).json({error:"APK final ainda não disponível."});res.download(path.join(dir,meta.output),"maurxh-modified.apk")}catch(e){res.status(404).json({error:e.message})}
});
app.listen(PORT,()=>console.log(`MAURXH APK AI ouvindo na porta ${PORT}`));
