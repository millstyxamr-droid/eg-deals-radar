module.exports = {
  apps: [
    {
      name: 'amazon-deals-radar',
      script: 'scripts/radar_daemon.js',
      instances: 1,
      autorestart: true,
      watch: false,
      max_memory_restart: '900M',
      env: {
        NODE_ENV: 'production',
        PORT: 7860
      }
    },
    {
      name: 'amazon-telegram-bot',
      script: 'bot.js',
      instances: 1,
      autorestart: true,
      watch: false,
      max_memory_restart: '300M',
      env: {
        NODE_ENV: 'production'
      }
    }
  ]
};
