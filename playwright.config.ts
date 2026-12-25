import { constants, getPriority, setPriority } from 'node:os';

import { defineConfig, devices } from '@playwright/test';

import { swiftShaderOptions } from './e2e/browser';

// Локальные адреса мимо системного прокси: иначе и проверка готовности
// сервера, и сам браузер идут через него и получают 502 на свой же порт.
process.env.NO_PROXY = ['localhost', '127.0.0.1', process.env.NO_PROXY].filter(Boolean).join(',');
process.env.no_proxy = process.env.NO_PROXY;

// На Windows полный Chromium может рисовать сцену на видеокарте.
// Для CI и машин без WebGL2 оставляем прежний запуск. См. docs/playwright.md.
const localWindows = process.platform === 'win32' && !process.env.CI;
const useGpu = localWindows && process.env.SOLAR_SWIFTSHADER !== '1';

if (localWindows) {
  // Понижаем приоритет до запуска воркеров и браузера, не затрагивая терминал.
  const priority = constants.priority.PRIORITY_BELOW_NORMAL;
  if (getPriority() < priority) setPriority(0, priority);
}

const browserOptions = useGpu
  ? {
      channel: 'chromium',
      launchOptions: {
        // Playwright сам добавляет этот флаг. Не разрешаем тихий переход на CPU.
        ignoreDefaultArgs: ['--enable-unsafe-swiftshader'],
        args: ['--no-proxy-server', '--enable-gpu'],
      },
    }
  : { launchOptions: swiftShaderOptions };

/**
 * Сквозные тесты.
 *
 * Гоняются против dev-сервера, а не собранной страницы, и на то есть причина:
 * отладочный доступ `window.sim` существует только в режиме разработки. Через
 * него тест спрашивает у сцены то, чего не видно снаружи, - где камера, какая
 * экспозиция, в какой системе отсчёта наблюдатель. Проверять это по пикселям
 * было бы гаданием.
 *
 * Браузер один - Chromium. Сцена целиком построена на WebGL2 и шейдерах без
 * расширений, поэтому смысла в матрице браузеров нет: либо WebGL2 есть, либо
 * страницы нет вовсе.
 */
export default defineConfig({
  testDir: './e2e',
  // На CI кадры считает программный растеризатор, поэтому
  // на перелёт в пять секунд модельного времени уходит заметно больше.
  // Две минуты, а не полторы: время здесь уходит не на логику проверки, а на
  // кадры, и на загруженном runner тот же перелёт растягивается вдвое против
  // обычного. Проверка, которой не хватило срока, падает не по делу.
  timeout: 120_000,
  expect: { timeout: 20_000 },
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  // На CI к списку и HTML добавлен JSON: в нём время каждой проверки, и по
  // нему scripts/e2e-durations.mjs обновляет замеры, которыми доли CI делятся
  // по времени. На своей машине он не нужен - замеры оттуда не годятся.
  reporter: process.env.CI
    ? [['list'], ['html', { open: 'never' }], ['json', { outputFile: 'playwright-results.json' }]]
    : [['list']],

  use: {
    baseURL: 'http://127.0.0.1:5174',
    viewport: { width: 900, height: 600 },
    // Язык интерфейса выбирается по браузеру, а Playwright по умолчанию
    // представляется английским. Проверки ищут кнопки и подписи по русскому
    // тексту, поэтому браузер здесь русский; английский интерфейс проверяется
    // отдельно и задаётся там явно - ссылкой или своим контекстом.
    locale: 'ru-RU',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },

  projects: [
    {
      name: 'chromium',
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 900, height: 600 },
        ...browserOptions,
      },
    },
  ],

  webServer: {
    // Явный IPv4: без --host vite слушает только ::1, и проверка готовности
    // по 127.0.0.1 не проходит.
    command: 'npm run dev -- --host 127.0.0.1 --port 5174 --strictPort',
    url: 'http://127.0.0.1:5174',
    reuseExistingServer: !process.env.CI,
    timeout: 60_000,
  },
});
