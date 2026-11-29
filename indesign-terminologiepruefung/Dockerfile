# Terminologie-Server (zentrale Datenbank + Weboberfläche)
FROM node:22-alpine

WORKDIR /app
COPY server ./server
# Der Server nutzt dieselbe Prüflogik wie das Plugin (Import, Validierung, Testfeld)
COPY plugin/src/core ./plugin/src/core
COPY plugin/terms ./plugin/terms

RUN mkdir -p /data && chown node:node /data
ENV NODE_ENV=production \
    PORT=8090 \
    DB_FILE=/data/terminologie.db
VOLUME /data
EXPOSE 8090
USER node

HEALTHCHECK --interval=30s --timeout=5s CMD wget -qO- http://127.0.0.1:8090/api/health || exit 1
CMD ["node", "--disable-warning=ExperimentalWarning", "server/src/server.js"]
