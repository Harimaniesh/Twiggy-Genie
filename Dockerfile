FROM node:24-slim

WORKDIR /app
COPY package*.json ./
RUN npm ci

COPY tsconfig.json ./
COPY src ./src
COPY public ./public
COPY eval-results.json ./
COPY data/twiggy_genie_v1 ./data/twiggy_genie_v1

ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV PORT=3000

EXPOSE 3000
CMD ["npx", "tsx", "src/server.ts"]
