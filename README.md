# Tailog — 航拍飞机注册号识别与个人机队归档图库

Tailog 是一款面向航拍摄影师的**完全独立运行** Web 应用（无需依赖任何第三方宿主或云端账号即可开箱使用），支持从主流相机 RAW 原片毫秒级提取预览图与完整 EXIF 器材参数，结合**视觉大模型 + 全球 63 万+ 民航机队与机龄本地双库 + 历史涂装按日匹配**，自动完成注册号识别、机型校准、连拍优选去重与图库归档统计。

---

## 核心特性

- **多品牌 RAW 原片毫秒级解析与完整 EXIF 器材识别**
  - 支持富士 `.RAF`（含内嵌 JPEG APP1 EXIF 提取）、佳能 `.CR2 / .CR3`、尼康 `.NEF`、索尼 `.ARW`、松下 `.RW2`、奥林巴斯 `.ORF`、通用 `.DNG`、宾得 `.PEF` 及 `.JPG / .PNG / .WEBP`。
  - 自动提取拍摄时间、相机机身、镜头型号、焦距（含等效焦距）、光圈、快门与 ISO，且**全程只读，绝不改动任何原片**。
- **高精度注册号识别与防误纠错引擎**
  - 支持「宁缺毋滥」防猜号提示词约束，避免远距/极小注册号被强行脑补为假号；
  - 精确注册号优先联网补全航司并执行同廓形机型仲裁（如 A330/A340、A310/A350），杜绝误将正确注册号改写为同航司临近机号；
  - 内置 63 万+ 全球民航本地机队库（`tar1090-db` + `ADSBexchange`，约 24 MB，每 24 小时自动增量同步）与 Planespotters / ADSBdb / HexDB 免费多源复核；
  - 若非标准/军用/原型机号在机队库查实且与视觉机型航司一致，自动豁免静态编码规则告警。
- **多云端视觉 API + 本机离线模型自由切换**
  - 在网页 **「模型与 API」** 页面直接图形化配置，支持 **智谱 BigModel（含免费 `glm-4v-flash`）**、**OpenAI**、**Google Gemini**、**通义千问 DashScope**、**硅基流动**、**OpenRouter**、**DeepSeek**、**Anthropic Claude**，以及 **Ollama / LM Studio / vLLM** 本地开源视觉模型。
  - 内置「一键环境与 API 完整性自检」，实时检查连通性与分环节路由状态。
- **高效航拍归档工作流**
  - 同文件夹连拍自动聚合，按清晰度优选最清晰帧入库；
  - 图库内置「全部 / 正式归档 / 无需复核 / 待复核 / 未识别」分组、多选批量删除/移入待复核/一键重校机队库；
  - 详情页支持点击拍摄日期查看当日全部照片、点击原始路径在资源管理器定位原片并复制路径、支持 CSV 导出与 Windows/macOS 标准归档重命名脚本导出。
- **隐私优先，默认纯本地运行**
  - **无需登录 Google 账号、无需配置 Firebase** 即可使用全部功能（归档数据默认保存在本机浏览器 IndexedDB 中）。
  - 如需多设备同步，可按 [docs/FIREBASE_SETUP.md](docs/FIREBASE_SETUP.md) 可选接入自己的免费 Firebase 项目开启 Google 登录与云端同步。

---

## 一、独立安装与启动教程（不依赖任何其他应用）

### 环境要求
- 安装 **Node.js 20 LTS**（或 18+）：前往 [https://nodejs.org](https://nodejs.org) 下载安装，安装时保持默认勾选 `Add to PATH`。

### 方式 A：Windows 一键独立启动（推荐）
1. 下载或克隆本仓库到本机任意目录（例如 `D:\Tailog`）：
   ```bash
   git clone https://github.com/tinymattlena-cpu/tailog.git
   ```
   或直接点击 GitHub 页面的 **Code → Download ZIP** 解压到本地文件夹。
2. 首次运行：双击根目录的 **`start-windows.bat`**。
   - 脚本会自动完成：`npm install` 安装依赖 → 生成 `.env` → 下载全球民航本地机队库（约 24 MB）→ 构建前端 → 启动 `http://localhost:3000` 并自动打开浏览器。
3. **（强烈推荐）创建桌面图标，以后免黑窗一键打开**：
   - 双击根目录的 **`create-desktop-shortcut.vbs`**，会在桌面生成 **「Tailog 航拍归档」** 快捷方式；
   - 以后直接双击桌面图标，即可在后台静默启动 Tailog 并自动打开浏览器，完全独立于任何开发工具。

### 方式 B：macOS / Linux 一键启动
```bash
git clone https://github.com/tinymattlena-cpu/tailog.git
cd tailog
chmod +x start-mac-linux.sh
./start-mac-linux.sh
```
服务就绪后将自动打开 `http://localhost:3000`。

### 方式 C：Docker 部署（可选）
```bash
cp .env.example .env
docker compose up -d --build
```
访问 `http://localhost:3000`。

---

## 二、首次使用配置指南（2 分钟上手）

打开 `http://localhost:3000` 后，点击顶部导航 **「模型与 API」**：

### 方案 1：使用云端视觉 API（推荐新手 / 轻薄本，免显卡）
1. 在「主流云端视觉 API 预设」中选择任意平台（例如 **智谱开放平台 BigModel**，提供免费视觉模型 `glm-4v-flash` / `glm-4.6v-flash`；或 OpenAI / 通义千问 / Gemini / OpenRouter 等）；
2. 填入你的 API Key（系统仅保存在本机 `.env`，不会上传第三方）；
3. 在「分环节路由策略」中将初筛 / 裁剪 / 高清复核均指向已配置的通道，点击 **「保存配置」**；
4. 点击 **「立即检查 API 与本地模型完整性」**，全部显示绿色就绪即可开始批量导入！

### 方案 2：纯本地离线识别（零 API 费用，需本机显存/统一内存）
1. 安装 [Ollama](https://ollama.com/download) 并拉取视觉模型（推荐 `qwen2.5vl:7b` 或 `qwen3-vl:8b`）：
   ```bash
   ollama pull qwen2.5vl:7b
   ```
   > 也可以在首次运行脚本时附加 `--with-ollama` 参数（如 `start-windows.bat --with-ollama`）自动检测安装。
2. 在网页「模型与 API」中点选 **Ollama (本机 11434)** 预设并保存，导入页面即可选择「纯本地」或「本地 + 机队库」模式。

---

## 三、关于 Google 账号登录与云端同步（可选）

**重要说明：**
- **直接克隆本仓库后，应用默认以「纯本地模式」运行，不显示 Google 登录按钮，也完全不影响任何识别与归档功能。**
- 如果你想开启右上角的 **「Google 登录同步」**（将照片索引同步到 Firestore 实现多设备共享），因为 Google OAuth 与 Firebase 域名授权绑定在各自独立的 Firebase 项目下，**每位部署者需要配置自己的免费 Firebase 项目**（Spark 免费额度对个人拍机归档完全够用）。
- 完整图文步骤（含解决 `auth/unauthorized-domain` 报错、部署 `firestore.rules` 安全规则）请查看：
  👉 **[Firebase 与 Google 登录配置教程（docs/FIREBASE_SETUP.md）](docs/FIREBASE_SETUP.md)**

---

## 四、常见问题排查

| 问题现象 | 排查与解决方法 |
| --- | --- |
| 打开页面提示无法连接 `localhost:3000` | 请确认已双击 `start-windows.bat` 或桌面快捷方式，并等待首次加载 63 万机队库完成（约 5~8 秒）。 |
| 点击「原始路径」未定位到原片 | 本机需保持 `.env` 中 `ENABLE_LOCAL_FS_SCAN="true"` 且通过 `http://localhost:3000` 访问；若照片位于移动硬盘/SD 卡，确保已插盘即可跨盘自动定位。 |
| 旧导入的富士 `.RAF` 照片显示「相机/镜头未记录」 | 点开照片详情，在「拍摄时间与相机 EXIF」右上角点击 **「重读原片 EXIF」** 即可无损补全；新导入的 `.RAF` / `.CR3` 会自动识别完整器材。 |
| 开启 Firebase 后点击 Google 登录弹窗报错 `auth/unauthorized-domain` | 前往 Firebase Console → **Authentication → Settings → Authorized domains**，添加 `localhost` 和 `127.0.0.1`（或你的公网域名）。详见 [docs/FIREBASE_SETUP.md](docs/FIREBASE_SETUP.md)。 |
| 3000 端口被其他程序占用 | 在 `.env` 中修改 `PORT="3001"` 并重启即可。 |

---

## 技术栈与目录结构

- 前端：React 19 + TypeScript + Vite + Tailwind CSS + Lucide Icons + `exifr`
- 后端：Node.js + Express + `tsx` + 全球民航双库（`server/fleetDb.ts`）+ 历史涂装库（`server/liveryHistoryDb.ts`）
- 可选云端：Firebase Authentication (Google) + Cloud Firestore（含完整安全规则 `firestore.rules`）

## License

MIT
