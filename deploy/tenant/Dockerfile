FROM node:24-bookworm-slim
WORKDIR /opt/dsh
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund && npm cache clean --force
COPY dist/ dist/
COPY examples/*plugins.json examples/
COPY deploy/tenant/*.mjs deploy/tenant/
USER 10001:10001
ENV HOME=/tmp NODE_ENV=production NARB_DISABLE_NATIVE_CACHE=1
CMD ["node", "deploy/tenant/server.mjs"]
