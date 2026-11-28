FROM node:22-slim
ENV NODE_ENV=production NODE_NO_WARNINGS=1 DATA_DIR=/data PORT=3000 TZ=Europe/Berlin
WORKDIR /app
COPY package.json server.js migrate-planner.js reset-password.js ./
COPY lib ./lib
COPY public ./public
RUN mkdir -p /data && chown node:node /data
USER node
VOLUME /data
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s CMD node -e "fetch('http://127.0.0.1:'+process.env.PORT+'/api/me',{headers:{'X-Requested-With':'zeiterfassung'}}).then(r=>process.exit(r.status===401||r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "server.js"]
