import './styles/main.css';
import { createDefaultBackend } from './core/storage.js';
import { TaskRepository } from './core/repository.js';
import { createApp } from './ui/app.js';
import { localDateString } from './core/text.js';

function boot() {
  const root = document.getElementById('root') || document.body;
  let backend;
  try {
    backend = createDefaultBackend();
  } catch (error) {
    // 存储完全不可用：不把「无法存储」误显示为空列表（F08 / 第 8 节）
    backend = createUnavailableBackend(error);
  }
  const repository = new TaskRepository(backend);
  const app = createApp({ repository, container: root, clock: () => localDateString() });
  app.start();
  return app;
}

function createUnavailableBackend(error) {
  return {
    kind: 'unavailable',
    async revision() {
      return 0;
    },
    async read() {
      throw error;
    },
    async write() {
      throw error;
    },
    async clear() {
      throw error;
    },
    onChange() {
      return () => {};
    },
  };
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', boot, { once: true });
} else {
  boot();
}
