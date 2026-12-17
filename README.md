# MAURXH APK AI — servidor v0.2

Este projeto é um **MVP de servidor**, não um conversor universal nem uma promessa de compatibilidade com qualquer APK.

## O que o mecanismo implementa
- Recebe um APK padrão por upload.
- Verifica a assinatura ZIP básica e descompila com Apktool.
- Envia arquivos textuais selecionados para um modelo de IA compatível com Chat Completions.
- A IA só pode propor substituições literais `oldText` → `newText` em caminhos existentes.
- O servidor valida que cada trecho antigo aparece exatamente uma vez.
- Nada é aplicado até o usuário aprovar a proposta.
- A aplicação valida novamente todos os trechos antes de escrever qualquer arquivo.
- Tenta reconstruir, alinhar, assinar e verificar o APK.

## Limites importantes
- Não garante que a IA compreenda qualquer aplicativo, nem que a alteração funcione como esperado.
- APKs ofuscados, protegidos, com código nativo, bibliotecas especiais, splits, recursos incomuns ou formatos não suportados podem falhar.
- Nesta versão a IA recebe arquivos textuais (XML, Smali, etc.) com limites de contexto. Ela não altera binários nem executa o APK.
- A validação garante que somente os arquivos/cadeias aprovados pelo patch sejam escritos; não consegue provar que uma mudança pequena não terá efeitos indiretos no app.
- O APK reconstruído recebe assinatura nova. Normalmente não atualiza por cima do original assinado por outra chave; pode ser necessário desinstalar o original, perdendo dados locais.
- Use somente APKs seus ou para os quais você tenha autorização. Não use para remover controles de segurança, licenças, pagamentos ou proteções.

## Implantação com Docker
1. Instale Docker em um servidor Linux confiável.
2. Copie esta pasta para o servidor.
3. Crie `.env` baseado em `.env.example` e configure `APP_PASSWORD` e `AI_API_KEY`.
4. Construa e inicie:

```bash
docker build -t maurxh-apk-ai .
docker run -d --name maurxh-apk-ai \
  --restart unless-stopped \
  --env-file .env \
  -p 3000:3000 \
  -v maurxh-data:/data \
  maurxh-apk-ai
```

5. Configure HTTPS com um proxy reverso (Caddy, Nginx ou serviço equivalente). Não exponha upload de APK em HTTP público.
6. Abra `https://SEU-DOMINIO` no celular, informe a URL e a mesma `APP_PASSWORD`.

## API usada pela interface
- `GET /api/health`
- `POST /api/jobs` — multipart `apk`
- `POST /api/jobs/:id/proposals` — JSON `{ "request": "..." }`
- `POST /api/jobs/:id/proposals/:proposalId/apply`
- `POST /api/jobs/:id/build`
- `GET /api/jobs/:id/download`

Todas as rotas `/api` exigem o cabeçalho `x-app-password`.

## Antes de uso real
Este MVP ainda precisa de endurecimento de produção: autenticação por usuário, quotas, limpeza automática de jobs, antivírus/varredura de arquivos, isolamento por contêiner por job, limites de CPU/memória, logs sem dados sensíveis, backups e revisão de segurança. O armazenamento guarda APKs enviados e keystores de assinatura; proteja o volume `/data`.
