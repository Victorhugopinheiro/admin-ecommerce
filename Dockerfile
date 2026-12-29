# Stage 1: build the static files.
FROM node:26-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
# --ignore-scripts skips the husky "prepare" script, which needs git.
RUN npm ci --include=dev --ignore-scripts --no-audit --no-fund
COPY . .
# The API address is written into the browser's JavaScript during the build.
# Changing it needs a new build, not only a restart.
ARG VITE_API_BASE_URL
ENV VITE_API_BASE_URL=$VITE_API_BASE_URL
RUN test -n "$VITE_API_BASE_URL" || { echo "VITE_API_BASE_URL is empty. Set it as a build variable."; exit 1; }
RUN npm run build

# Stage 2: nginx with only the finished files. No Node.js, no source code.
# This image runs as a normal user, so it listens on 8080 instead of 80.
FROM nginxinc/nginx-unprivileged:1.30-alpine
COPY nginx/default.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/dist /usr/share/nginx/html
EXPOSE 8080
# Coolify keeps the old version online until this passes.
HEALTHCHECK --interval=10s --timeout=3s --start-period=5s --retries=3 \
  CMD wget -q -O /dev/null http://127.0.0.1:8080/ || exit 1
