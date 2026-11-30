FROM node:24-slim
WORKDIR /app
ENV NODE_ENV=production HOST=0.0.0.0 PORT=3000
COPY --chown=node:node .output .output
RUN mkdir -p .vitehub/data && chown node:node .vitehub/data
USER node
VOLUME /app/.vitehub/data
EXPOSE 3000
CMD ["node", ".output/server/index.mjs"]
