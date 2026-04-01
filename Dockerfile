FROM mcr.microsoft.com/playwright:v1.52.0-noble

ENV NODE_ENV=production

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY . .

USER pwuser

CMD ["node", "index.js"]