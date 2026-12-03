FROM node:22-bookworm

WORKDIR /app

# Copy package manifests first for layer caching
COPY package*.json ./
RUN npm ci --omit=dev

# Install Playwright Chromium & system dependencies
RUN npx playwright install --with-deps chromium

# Copy project source
COPY . .

# Ensure data directory exists for SQLite
RUN mkdir -p data

ENV NODE_ENV=production
ENV PORT=7860
# Run the interactive Telegram bot alongside the radar
ENV RUN_BOT=true

EXPOSE 7860

CMD ["node", "scripts/radar_daemon.js"]
