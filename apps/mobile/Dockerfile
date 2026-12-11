# syntax=docker/dockerfile:1

FROM node:26-alpine
WORKDIR /app

COPY package.json package-lock.json ./
COPY packages/shared/package.json packages/shared/package.json
COPY apps/api/package.json apps/api/package.json
COPY apps/mobile/package.json apps/mobile/package.json
COPY e2e/package.json e2e/package.json
RUN npm ci

COPY tsconfig.base.json ./
COPY packages/shared packages/shared
COPY apps/mobile apps/mobile

RUN npm run build --workspace=@qm/shared

EXPOSE 8081 19000 19001 19002
ENV EXPO_NO_TELEMETRY=1

CMD ["npm", "run", "start", "--workspace=@qm/mobile"]
