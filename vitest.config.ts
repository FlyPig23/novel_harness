import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // 测试一次要写上千个小文件。每个都等内容落盘（macOS 上是 F_FULLFSYNC，一次写入从 0.3 毫秒变成 7 毫秒），
    // 整套测试要从 2 秒变成 30 多秒，长书的几条还会超时，所以测试里关掉（见 src/manuscript-storage.ts 的 writeAtomic）。
    // 真的落盘那条路由 test/audit-storage.test.ts 里“写文件：内容落盘以后才改名”那一组在不设这个开关的情况下走。
    env: { NH_NO_FSYNC: '1' },
    // 测试建的临时文件夹都放进这一次专用的文件夹，跑完整个删掉（见 test/helpers/tmp-root.ts）
    globalSetup: ['test/helpers/tmp-root.ts'],
  },
});
