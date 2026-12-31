FROM node:24-bookworm-slim
WORKDIR /opt/studio
COPY package*.json dsh-app-*.tgz ./
RUN if [ -f package-lock.json ]; then npm ci --ignore-scripts --omit=dev --no-audit --no-fund; else npm install --ignore-scripts --omit=dev --no-audit --no-fund; fi
COPY serve-studio.mjs studio-host.mjs extensions.mjs studio-access.mjs knowledge-access.mjs onboarding.mjs ./
ENV HOME=/tmp
USER node
CMD ["node", "serve-studio.mjs"]
