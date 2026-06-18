# --- build stage ---------------------------------------------------------
FROM node:22-alpine AS build
WORKDIR /app

# Install deps first (cached unless package*.json changes).
COPY package.json package-lock.json ./
RUN npm ci

# Build the static site into /app/dist.
COPY . .
RUN npm run build

# --- serve stage ---------------------------------------------------------
FROM nginx:1.27-alpine AS serve
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/dist /usr/share/nginx/html
EXPOSE 80
CMD ["nginx", "-g", "daemon off;"]
