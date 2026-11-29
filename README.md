# Tailog — 航拍飞机注册号自动识别与图库归档工具

专为拍机飞友打造的免费开源工具：**不用懂代码、不用登录账号、不改任何原片**，直接读取你的富士 `.RAF` / 佳能 `.CR2/.CR3` / 尼康 `.NEF` / 索尼 `.ARW` / `.DNG` / `.JPG` 照片，自动识别飞机注册号、机型、航司、机龄与机身镜头 EXIF，自动整理连拍并生成个人机队图库。

---

## 新手怎么安装？（任选最顺手的 1 种方式）

### 方式一：纯点鼠标 3 步安装（不会用 GitHub 也能 3 分钟搞定，推荐 Windows 用户）

1. **先装一个免费基础软件 Node.js**（只需要装这一次）
   - 打开 [https://nodejs.org](https://nodejs.org)，点击页面上最大的绿色按钮（LTS 长期支持版）下载；
   - 双击安装包，**一路点「下一步 / Next」** 装完即可（不用改任何选项）。
2. **下载本软件**
   - 回到当前 GitHub 页面，点击右上方绿色的 **`<> Code`** 按钮 → 点击最下面的 **`Download ZIP`**；
   - 把下载好的压缩包解压到一个好找的文件夹（例如 `D:\Tailog`）。
3. **双击启动**
   - 打开解压出来的文件夹，找到 **`start-windows.bat`** 双击运行；
   - 第一次运行会自动下载依赖和 63 万+ 全球民航机队库（大约等待 1~2 分钟），完成后会**自动弹出浏览器**打开 Tailog！
   - **想以后在桌面直接点图标打开？** 再双击一次文件夹里的 **`create-desktop-shortcut.vbs`**，桌面就会出现 **「Tailog 航拍归档」** 图标，以后直接双击桌面图标就能用。

> **macOS / Linux 用户**：解压后打开「终端」，把文件夹拖进终端（或 `cd` 进入目录），依次粘贴运行：
> ```bash
> chmod +x start-mac-linux.sh && ./start-mac-linux.sh
> ```

---

### 方式二：让 AI 助手全自动帮你安装并检验（DeepSeek Harness / Cursor / Claude Code / Antigravity 等）

如果你正在使用 **DeepSeek Harness** 或其他能操作电脑终端的 AI 编程/桌面助手，**完全不用自己折腾**——直接把下面这段话完整复制发给它，它会自动完成下载、安装、检验和创建桌面图标：

```text
请帮我在本地自动安装、启动并检验 Tailog 航拍识别软件，仓库地址是：
https://github.com/tinymattlena-cpu/tailog.git

请按顺序自动完成以下操作并在最后告诉我结果：
1. 检查本机是否已安装 Node.js（建议 20 LTS）和 Git；如果缺少，请帮我用 winget / brew 自动安装或给出下载链接。
2. 将仓库克隆到本地合适目录（例如 Windows 放 D:\Tailog 或用户目录\Tailog，macOS 放 ~/Tailog）。
3. 进入目录依次执行：
   - npm install --legacy-peer-deps
   - node scripts/auto-setup.mjs
   - npm run build
4. 启动独立服务并自动检验：访问 http://127.0.0.1:3000/api/config 确认返回 HTTP 200 且全球机队库（fleetDbStatus.loadedCount）已加载超过 50 万条记录。
5. 如果是 Windows，请帮我运行 create-desktop-shortcut.vbs 在桌面创建「Tailog 航拍归档」快捷方式，然后打开浏览器访问 http://localhost:3000。
```

---

### 方式三：Windows PowerShell 一行命令自动安装（进阶快捷）

按 `Win + X` 打开 **终端 / PowerShell**，复制粘贴下面整段回车，会自动下载、安装并启动：

```powershell
git clone https://github.com/tinymattlena-cpu/tailog.git "$HOME\Tailog"; cd "$HOME\Tailog"; .\start-windows.bat
```

---

## 打开网页后怎么开始识别？（只需 1 分钟）

打开 `http://localhost:3000` 后，点击顶部菜单 **「模型与 API」**，选一种识别方式：

### 推荐新手：填一个免费云端视觉 API（不吃显卡，轻薄本也能秒跑）
1. 在「主流云端视觉 API 预设」中点击 **智谱开放平台（BigModel）**（提供免费视觉模型 `glm-4v-flash` / `glm-4.6v-flash`；也支持 OpenAI、通义千问、Gemini、硅基流动、OpenRouter、DeepSeek、Claude）；
2. 前往对应平台注册并复制一个 API Key 粘贴进去（只保存在你自己电脑本地，绝不上传）；
3. 点击 **「保存配置」** → 点击 **「立即检查 API 与本地模型完整性」**，看到绿色通过就可以切到 **「批量导入」** 开始选照片文件夹识别了！

### 进阶选项：纯离线本地模型（完全免联网、零 API 费用，需独立显卡或 Mac M 系列芯片）
1. 前往 [https://ollama.com/download](https://ollama.com/download) 安装 Ollama；
2. 终端运行 `ollama pull qwen2.5vl:7b`（或 `qwen3-vl:8b`）；
3. 在网页「模型与 API」选择 **Ollama (本机 11434)** 并保存即可纯离线使用。

---

## 核心功能一览

- **多品牌 RAW 原片直读与完整 EXIF 器材提取**：支持富士 `.RAF`、佳能 `.CR2/.CR3`、尼康 `.NEF`、索尼 `.ARW`、松下 `.RW2`、奥林巴斯 `.ORF`、`.DNG`、`.PEF` 及 `.JPG/.PNG/.WEBP`，自动读出机身、镜头、焦距、光圈、快门与 ISO，**全程只读，绝不改动原照片**。
- **63 万+ 全球民航机队与机龄双库**：内置 `tar1090-db` + `ADSBexchange` 本地双库（每日自动增量更新）与 Planespotters / ADSBdb / HexDB 多源校验；支持防猜号「宁缺毋滥」约束与同航司同廓形防误纠错。
- **连拍优选与高效归档**：同目录连拍自动去重并优选最清晰帧；支持「无需复核 / 待复核 / 未识别」分区管理、多选批量删除/重校、详情页点击日期看当日全部照片、点击原始路径在资源管理器直达原片，以及 CSV / 重命名脚本导出。
- **隐私优先，默认纯本地运行**：不需要注册账号，数据默认存在本机浏览器中。

---

## 可选：开启 Google 登录与多设备云端同步

- **不配置 Firebase 也能 100% 完整使用本软件**（默认纯本地存储，界面不会弹出登录框）。
- 如果希望在不同电脑间同步图库，需要配置一个你自己的免费 Firebase 项目（Spark 免费套餐即足够个人使用），详细图文教程见：
  👉 **[Firebase 与 Google 登录配置教程（docs/FIREBASE_SETUP.md）](docs/FIREBASE_SETUP.md)**

---

## 常见问题

| 遇到什么问题 | 怎么解决 |
| --- | --- |
| 双击 `start-windows.bat` 提示找不到 Node.js | 请先安装 [Node.js LTS](https://nodejs.org)，装完后重新双击即可。 |
| 双击桌面图标后网页没立刻出来 | 首次启动需要约 5~8 秒加载 63 万条机队库，稍等几秒会自动弹出；想关闭后台服务可双击 `stop-windows.bat`。 |
| 怎么停止或更新软件？ | 停止后台运行双击 `stop-windows.bat`；更新时重新下载新版覆盖或运行 `git pull` 后再运行 `npm run build`。 |
| 3000 端口被占用 | 用记事本打开目录里的 `.env`，把 `PORT="3000"` 改成 `PORT="3001"` 后重启。 |
| 开启 Firebase 后 Google 登录报 `unauthorized-domain` | 到 Firebase 控制台 `Authentication → Settings → Authorized domains` 添加 `localhost` 和 `127.0.0.1`，详见 [docs/FIREBASE_SETUP.md](docs/FIREBASE_SETUP.md)。 |

## License

MIT
