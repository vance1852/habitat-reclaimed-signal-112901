# 再生水演练规程的同步语义与闸组编译

fixtures/program.txt 保存源声明或示例规程。fixtures/records.json 保存与之对应的合成工位或业务记录。

## 交换约定

每拍有固定拍号。previous 在当前拍读上一拍确证值，第一拍使用声明初值。反馈只模拟信号，不产生现场操作。confirmed 记录实际闸状态，ack 只记录报文到达。

## 读取资料

使用 Node.js 24.22.2，依赖为标准库。在项目根目录运行 node --test 核对交换资料，运行 node input.mjs 可查看源声明大小及记录根字段。亦可给读取入口传入相同格式的另一个资料目录。manifest.json 保存源声明和记录原始字节的 SHA-256。
