// 驱动错误类型。单独成文件：驱动适配器和节点程序都从这里导入，避免与节点主程序循环依赖。

/** kind 决定发送结果：offline / rejected → 确定未发；risk → 熔断；timeout → 结果不明。 */
export class DriverError extends Error {
  constructor(kind, message, extra = {}) {
    super(message);
    this.name = 'DriverError';
    this.kind = kind; // 'offline' | 'rejected' | 'risk' | 'timeout'
    Object.assign(this, extra);
  }
}
