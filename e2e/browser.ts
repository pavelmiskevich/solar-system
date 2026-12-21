// Одни и те же флаги нужны на CI и в отдельном тесте программной отрисовки.
export const swiftShaderOptions = {
  args: [
    '--enable-unsafe-swiftshader',
    '--no-proxy-server',
    '--use-gl=angle',
    '--use-angle=swiftshader',
  ],
};
