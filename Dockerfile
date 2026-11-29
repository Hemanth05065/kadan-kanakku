# Kadan Kanakku: build the app, then serve it with nginx.
# No keys needed: without Supabase settings it runs in demo mode (a seeded shop kept in the
# browser), and speech runs on the device. See docker-compose.yml.

FROM node:24-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
# Install scripts are skipped: the build needs none (they only fetch Node-side AI runtimes).
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY . .
# Optional cloud mode: pass these as build args (docker compose reads them from .env).
ARG VITE_SUPABASE_URL=
ARG VITE_SUPABASE_ANON_KEY=
ENV VITE_SUPABASE_URL=$VITE_SUPABASE_URL \
    VITE_SUPABASE_ANON_KEY=$VITE_SUPABASE_ANON_KEY
RUN npm run build

FROM nginx:1.27-alpine
COPY docker/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/dist /usr/share/nginx/html
EXPOSE 80
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s CMD wget -q -O /dev/null http://127.0.0.1/ || exit 1
