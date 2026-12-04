import { defineConfig } from 'vite';

export default defineConfig(({ command, mode }) => {
  const demo = command === 'serve' && mode === 'demo';
  return {
    plugins: [{
      name: 'telegram-script',
      transformIndexHtml() {
        if (demo) return;
        return [{ tag: 'script', attrs: { src: 'https://telegram.org/js/telegram-web-app.js' }, injectTo: 'head-prepend' }];
      },
    }],
    server: {
      host: '127.0.0.1',
      proxy: demo ? undefined : {
        '/api': 'http://127.0.0.1:3000',
        '/download': 'http://127.0.0.1:3000',
      },
    },
  };
});
