FROM node:24-alpine
RUN apk add --no-cache su-exec
WORKDIR /app
COPY server.mjs store.mjs agenda.mjs stripe.mjs admin.html admin.js ./
ENV NODE_ENV=production
CMD ["sh", "-c", "mkdir -p /data && chown node:node /data && chmod 700 /data && exec su-exec node node server.mjs"]
