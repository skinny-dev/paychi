FROM node:22-alpine
WORKDIR /app
COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/core/package.json packages/core/
COPY apps/telegram-bot/package.json apps/telegram-bot/
RUN npm ci --omit=optional
COPY packages packages
COPY apps apps
COPY config config
USER node
CMD ["npm", "run", "bot"]
