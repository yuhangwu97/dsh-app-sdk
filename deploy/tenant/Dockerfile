FROM node:24-bookworm-slim AS build
WORKDIR /opt/dsh
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY tsconfig.json ./
COPY src/ src/
RUN npm run build:core
# Keep pg (a host dependency) and its locked transitive dependencies in the
# private worker. The public SDK still does not require a database driver.
RUN node -e 'const p=require("./package.json");p.dependencies.pg=p.devDependencies.pg;delete p.devDependencies.pg;require("fs").writeFileSync("package.json",JSON.stringify(p))' \
 && npm prune --omit=dev --ignore-scripts --offline --no-audit --no-fund \
 && node -e 'require("pg")'

FROM node:24-bookworm-slim
WORKDIR /opt/dsh
COPY package.json package-lock.json ./
COPY --from=build /opt/dsh/node_modules node_modules/
COPY --from=build /opt/dsh/dist dist/
COPY examples/*plugins.json examples/
COPY deploy/tenant/*.mjs deploy/tenant/
USER 10001:10001
ENV HOME=/tmp NODE_ENV=production NARB_DISABLE_NATIVE_CACHE=1
CMD ["node", "deploy/tenant/server.mjs"]
