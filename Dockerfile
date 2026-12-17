FROM node:22-bookworm
RUN apt-get update && apt-get install -y --no-install-recommends apktool apksigner zipalign default-jdk-headless ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json ./
RUN npm install --omit=dev
COPY server.js ./
COPY public ./public
RUN mkdir -p /data/jobs /data/incoming
ENV PORT=3000 DATA_DIR=/data
EXPOSE 3000
CMD ["npm","start"]
