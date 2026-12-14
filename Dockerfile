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
# Keep Node's resident memory low so the radar plus one Chromium stay under Render's 512 MB:
# fewer glibc malloc arenas, and a small young-generation heap (tested: about 50 MB less RSS
# for the radar process after repeated analysis/export passes over ~1,850 products).
ENV MALLOC_ARENA_MAX=2
ENV NODE_OPTIONS=--max-semi-space-size=4

EXPOSE 7860

CMD ["node", "scripts/radar_daemon.js"]
