FROM node:22-alpine
# git: App Factory keeps copies of the admins' template repos (src/guidance.js).
# openssl: makes each Android app's signing key (src/android.js).
RUN apk add --no-cache git openssl
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev
COPY src ./src
COPY public ./public
COPY legal ./legal
COPY android ./android
ENV NODE_ENV=production PORT=3000 DATA_DIR=/data TRAEFIK_DYNAMIC_DIR=/traefik-dynamic
RUN mkdir -p /data /traefik-dynamic
# Runs as root so it can write route files into the mounted proxy folder on the server.
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=3s CMD wget -qO- http://127.0.0.1:3000/health || exit 1
CMD ["node", "src/server.js"]
