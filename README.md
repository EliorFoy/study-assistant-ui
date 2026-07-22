# Study Assistant UI

一个基于 [Assistant UI](https://www.assistant-ui.com/) 和 Next.js 的本地学习助手。它把普通学习对话、学习支线、联网搜索、代码编辑器、项目文件树、只读代码 Agent 和学习终端整合在同一个界面中。

> 本项目默认面向本机使用。API Key、API 配置和聊天偏好保存在浏览器本地；工作区绑定信息保存在项目目录下的 `.data/` 中，并已加入 `.gitignore`。

## 功能

### 学习对话

- 使用 Assistant UI 原生会话、消息、引用、模型选择和工具调用组件
- 本地持久化多会话历史
- 支持主聊天和独立的学习支线
- 主聊天选中文字后，可引用到学习支线继续深挖
- 支持流式输出、推理过程和推理强度选择
- 支持 OpenAI Chat Completions、OpenAI Responses 和 Anthropic 兼容接口
- 支持 Bing、Tavily 和 SearXNG 联网搜索

### API 与模型配置

- 可以保存多套 API 配置并快速切换
- 同一个 Base URL 可以保存多个模型名称
- 每套配置独立保存 Provider、Base URL、API Key、模型列表、温度、最大输出长度等参数
- 聊天模型下拉框只显示当前 API 配置中保存的模型
- 可在设置面板直接测试模型连接

### 代码学习模式

- 内嵌 Monaco Editor
- 项目文件树与全文搜索
- 多标签打开、编辑和保存文件
- TypeScript / JavaScript 补全、悬停、诊断和跳转能力
- 问题面板可定位到诊断位置
- 选中代码后：
  - **添加到主聊天**：只把代码上下文填入输入框，由用户补充问题后发送
  - **解释**：自动附带解释提示并直接发送
- 聊天中的代码卡片可点击跳回对应文件和行号
- 文件树右键支持：
  - 新建文件
  - 新建文件夹
  - 将文件内容或目录清单添加到主聊天

### 只读代码 Agent

开启“只读 Agent”后，模型可以调用：

- `get_workspace_info`：查看当前工作区信息
- `list_dir`：列出目录内容
- `read_file`：按需读取文本文件
- `search_text`：搜索项目文本

工具过程以 Assistant UI 原生折叠卡片显示，不会把完整 JSON 直接混入回答正文。

Agent 不会自动修改文件。单轮默认最多执行 24 次工具调用，服务端安全上限为 32 次；达到上限后会基于已获取的信息生成总结。连续重复相同工具调用会提前停止，避免死循环。

### 学习终端

- 使用 xterm.js 显示命令输出
- 命令只能由用户输入和执行
- 仅开放经过校验的 `npm`、`node`、`python`、`git` 等白名单命令
- AI 只能建议命令，不能直接操作终端

## 环境要求

- Node.js 20 或更高版本
- npm
- Windows、macOS 或 Linux
- 使用本地模型服务时，需要该服务允许当前应用访问

## 快速开始

```bash
git clone <your-repository-url>
cd study-assistant-ui
npm install
npm run dev:8096
```

浏览器访问：

```text
http://127.0.0.1:8096
```

Windows 也可以双击：

```text
start-study-assistant.cmd
```

该脚本会自动检查 Node.js、安装缺失依赖、启动开发服务器并打开浏览器。使用 `--no-browser` 可以禁止自动打开浏览器：

```bat
start-study-assistant.cmd --no-browser
```

## 配置模型服务

打开右上角“设置”，填写：

1. API 类型
2. Base URL
3. API Key
4. 当前模型
5. 此 API 可用模型（每行一个）
6. 其他生成参数

例如，本地 OpenAI Responses 兼容服务可以配置为：

```text
API 类型: OpenAI Responses
Base URL: http://localhost:12582/v1
当前模型: Qwen3.6-35b-a3b-nvfp4
```

API Key 请只在应用设置界面填写，不要写入源码、README 或提交到 Git。

## 使用代码工作区

1. 点击顶部“代码学习”
2. 输入项目绝对路径，例如：

```text
F:\code\study-assistant-ui
```

3. 点击“绑定项目”
4. 在左侧文件树打开或搜索文件
5. 选中代码，将其添加到主聊天或直接请求解释
6. 需要模型查看更多项目内容时，开启“只读 Agent”

## 安全说明

代码学习模式会在运行 Next.js 的本机进程中访问工作区，因此请注意：

- 只绑定你信任的项目目录
- 工作区 API 会阻止访问绑定目录之外的路径
- `.git`、`node_modules`、`.next`、`.env` 等目录或敏感文件默认被忽略
- 大文件和二进制文件不会直接读取到对话中
- 文件写入只能由用户通过编辑器保存或文件树新建操作触发
- 终端命令经过白名单和字符校验
- 不建议把应用直接暴露到公网

## 常用命令

```bash
# 开发服务器
npm run dev:8096

# 类型检查
npm run typecheck

# 生产构建
npm run build

# 生产启动
npm run start
```

## 技术栈

- Next.js 16
- React
- TypeScript
- Assistant UI
- Monaco Editor
- xterm.js
- Tailwind CSS
- react-resizable-panels

## 数据存储

- API 配置、模型列表和界面偏好：浏览器 `localStorage`
- 会话历史：Assistant UI 本地/服务端存储适配层
- 当前工作区绑定：`.data/workspace.json`

`.data/`、环境变量文件、构建产物和本地测试截图均已加入 `.gitignore`。

## 项目状态

项目仍在持续迭代。提交 Issue 时建议附上：

- 浏览器和操作系统版本
- 使用的 Provider 类型
- 是否开启代码学习、联网搜索或只读 Agent
- 控制台或接口错误信息（请先移除 API Key）
