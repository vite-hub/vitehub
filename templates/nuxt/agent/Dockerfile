FROM node:24-slim
WORKDIR /app
ENV NODE_ENV=production HOST=0.0.0.0 PORT=3000 VITEHUB_AGENT_STATE_URL=file:/app/.vitehub/data/agent-state.sqlite
COPY .output .output
VOLUME /app/.vitehub/data
EXPOSE 3000
CMD ["node", ".output/server/index.mjs"]
