# Tailog — 航拍飞机注册号自动识别与个人机队图库

专为拍机飞友打造的免费开源航拍整理工具：**不用懂代码、默认纯本地免登录、不修改任何原片**，直接只读扫描你的富士 `.RAF` / 佳能 `.CR2/.CR3` / 尼康 `.NEF` / 索尼 `.ARW` / `.DNG` / `.JPG` 照片，自动过滤无飞机废片、优选连拍最清晰帧、识别飞机注册号 / 机型 / 航司并经 63 万+ 全球民航机队库校准，生成可按日期、航司、机族检索的个人机队图库，并支持端到端加密同步至手机随时浏览。

> 最新版本变更详情请查看 👉 **[更新日志 (CHANGELOG.md)](CHANGELOG.md)**

---

## 一、如何安装与独立运行？

### 方式一（最简易 · 强烈推荐）：直接让 AI 智能体一键全自动安装

**完全不用自己折腾命令行或配置环境**——国内用户可直接使用 **DeepSeek Harness**（海外或开发者亦可使用 Antigravity / Cursor / Claude Code 等任意能操作本地终端的 AI 智能体），**把下面这段话完整复制发给它**，它会自动完成下载、安装、检验、独立后台启动和创建桌面图标：

```text
请帮我在本地自动安装、启动并检验 Tailog 航拍识别软件，仓库地址是：
https://github.com/tinymattlena-cpu/Tailog.git

请按顺序自动完成以下操作并在最后告诉我结果：
1. 检查本机是否已安装 Node.js（建议 20 LTS）和 Git；如果缺少，请帮我用 winget / brew 自动安装或给出下载链接。
2. 将仓库克隆到本地合适目录（例如 Windows 放 D:\Tailog 或用户目录\Tailog，macOS 放 ~/Tailog）。
3. 进入目录依次执行：
   - npm install --legacy-peer-deps
   - node scripts/auto-setup.mjs
   - npm run build
4. 启动独立后台服务并自动检验：访问 http://127.0.0.1:3000/api/config 确认返回 HTTP 200 且全球机队库（fleetDbStatus.loadedCount）已加载超过 50 万条记录。
5. 如果是 Windows，请帮我运行 create-desktop-shortcut.vbs 在桌面创建「Tailog 航拍归档」快捷方式，然后打开浏览器访问 http://localhost:3000。
```

---

### 方式二：Windows 传统手动双击安装

1. **先安装免费基础软件 Node.js**（只需要装这一次）
   - 打开 [https://nodejs.org](https://nodejs.org)，点击页面上最大的绿色按钮（LTS 长期支持版）下载；
   - 双击安装包，**一路点「下一步 / Next」** 装完即可（不用改任何选项）。
2. **下载本软件**
   - 回到当前 GitHub 页面，点击右上方绿色的 **`<> Code`** 按钮 → 点击 **`Download ZIP`**；
   - 把下载好的压缩包解压到一个好找的文件夹（例如 `D:\Tailog`）。
3. **双击启动**
   - 打开解压出来的文件夹，双击 **`start-windows.bat`**；
   - 首次运行会自动安装依赖并下载 63 万+ 全球民航机队库（约 1~2 分钟），完成后会**自动弹出浏览器**打开 `http://localhost:3000`。
   - **创建桌面图标**：双击文件夹里的 **`create-desktop-shortcut.vbs`**，桌面会生成 **「Tailog 航拍归档」** 图标，以后直接双击即可后台静默启动并打开网页。
   - **后台静默常驻 / 停止服务**：`start-tailog.ps1` 支持 `-NoBrowser` 参数，可配合 Windows 任务计划程序实现开机静默后台运行（完全独立，不依赖任何外部编辑器或 AI 宿主窗口）；需要停止后台服务时，双击 **`stop-windows.bat`** 即可。

> **macOS / Linux 用户**：解压后打开「终端」，进入目录执行：
> ```bash
> chmod +x start-mac-linux.sh && ./start-mac-linux.sh
> ```

---

### 方式三：Windows PowerShell 一行命令安装

按 `Win + X` 打开 **终端 / PowerShell**，复制粘贴下面整段回车：

```powershell
git clone https://github.com/tinymattlena-cpu/Tailog.git "$HOME\Tailog"; cd "$HOME\Tailog"; .\start-windows.bat
```

---

## 二、视觉识别配置（云端视觉 API 一键接入）

打开 `http://localhost:3000` 后，点击顶部导航栏 **「模型与 API」** 页面，按以下 3 步即可完成配置：

1. **获取任一主流云端视觉 API Key**
   - **智谱开放平台（推荐，国内直连，提供免费视觉模型 `glm-4.1v-thinking-flash` / `glm-4.6v-flash` / `glm-4v-flash`）**：访问 [https://open.bigmodel.cn](https://open.bigmodel.cn) 注册登录后，在「API 密钥」页面新建并复制密钥（形如 `xxxxxxxx.yyyyyyyy`）。
   - **Google Gemini**：访问 [https://aistudio.google.com/apikey](https://aistudio.google.com/apikey) 创建并复制以 `AIza` 开头的 API Key（预设已内置 OpenAI 兼容接口与 `gemini-2.5-flash` / `gemini-2.5-pro`）。
   - **其他平台**：同样支持阿里云百炼（通义千问 Qwen-VL）、硅基流动、OpenAI、OpenRouter、Anthropic Claude 等兼容接口。
2. **点选服务商预设并自动拉取模型**
   - 在 **「云端视觉服务商预设」** 中点击对应平台卡片（自动填充接口地址与推荐模型）；
   - 将密钥粘贴到 **「API Key」** 输入框，点击拉取模型列表即可在下拉框中自由选择「初筛快速模型」与「高清 / 小注册号复核模型」（官方免费模型带有明确标注，也支持手动输入模型 ID）；
   - 点击 **「保存云端 API 配置并自检」**，配置会自动写入本机 `.env` 并热加载生效。
3. **确认自检通过**
   - 页面顶部的环境完整度自检会实时验证 **云端视觉 API 连通性**、**63 万+ 全球机队库状态** 与 **原片定位通道**，全部显示绿色通过后即可前往 **「批量导入」** 开始识别。

---

## 三、核心功能一览（v1.3.0）

- **本地文件夹浏览器与多选子文件夹**
  - 支持直接打开硬盘 / SD 卡目录，左侧多级子文件夹树提供**多选复选框**（支持父子目录级联勾选、半选状态指示及一键全选/清空），右侧合并去重预览并一键批量识别。
  - 内置**隐形防重标记**（双指纹防跨目录同名冲突），断点续传或重复导入同一目录时自动跳过已识别原片，也可随时关闭强制重扫。
- **多品牌 RAW 原片直读、离线轻量预检与完整 EXIF 提取**
  - 支持富士 `.RAF`、佳能 `.CR2/.CR3`、尼康 `.NEF`、索尼 `.ARW`、松下 `.RW2`、奥林巴斯 `.ORF`、`.DNG`、`.PEF` 及 `.JPG/.PNG/.WEBP`，自动提取机身、镜头、焦距、光圈、快门与 ISO。
  - 集成轻量级离线 MediaPipe EfficientDet-Lite0 检测模型，导入时可快速筛除无飞机废片，节省 API 额度。
- **双阶段流水线识别与 63 万+ 全球民航防幻觉校准**
  - 本地连拍优选最清晰帧与云端多路并行识别解耦运行；内置 `tar1090-db` + `ADSBexchange` 本地双库（每日自动增量更新）与 Planespotters / ADSBdb / HexDB 多源校验，对明显编造或冲突的假注册号自动熔断。
- **图库归档与智能机族筛选**
  - 支持「无需复核 / 待复核 / 未识别」分区管理、忽略横杠的注册号检索、支持中英文/代码混搜的航司与机族下拉框。
  - 机族归类严格按「权威 ICAO 代码 → 机型全称 → 原始机族」分层规范化，消除重复与错误分类，并按数量降序自动将个位数架数的冷门机族折叠至「其他机族」。
  - 支持一键跳转本机资源管理器定位原片、CSV 台账导出与标准命名脚本导出。
- **EXIF 拍摄日期时间轴**
  - 顶部内置**拍摄日下拉选择器**与**日历选日控件**，一键精准定位任意外拍日（无记录日期可一键跳转至最近拍摄日），支持按日全选、Shift 连选与批量删除。
- **精简多维机队统计**
  - 按唯一注册号严格去重，提供 4 项核心 KPI、制造商机队份额堆叠条、机体构型分类（宽体 / 窄体 / 货机 / 支线 / 公务机）、可展开的航空公司 / 主流机族 / 具体细分机型排行、月度新机首拍趋势柱状图与高频拍摄 Top 5。
- **端到端加密手机端图库同步（可选）**
  - 支持将归档图库分片加密打包并一键发布至个人 Firebase Hosting 站点（支持自定义更改或一键随机生成防撞车 Firebase Project ID）；在手机浏览器输入访问口令即可随时看图、中英文/代码搜航司、修改注册号自动即时查号并双向同步至电脑端。
- **已归档照片一键自动审核（零 API 费用）**
  - 图库页内置基于 63 万+ 本地全球机队库的毫秒级批量审核机制，自动补全缺失机型/航司并标出查无此号或机族冲突的疑似误读记录，支持一键跳转集中复核。

---

## 四、可选：开启 Google 登录与多设备云端同步

- **不配置 Firebase 也能 100% 完整使用本软件**（默认纯本地浏览器 IndexedDB 存储，零外部依赖）。
- 如果希望在不同电脑间同步图库或启用加密手机端图库，需要配置一个你自己的免费 Firebase 项目（Spark 免费套餐即足够个人使用），详细图文教程见：
  👉 **[Firebase 与 Google 登录配置教程（docs/FIREBASE_SETUP.md）](docs/FIREBASE_SETUP.md)**

---

## 五、常见问题

| 遇到什么问题 | 怎么解决 |
| --- | --- |
| 双击 `start-windows.bat` 提示找不到 Node.js | 请先安装 [Node.js LTS](https://nodejs.org)，装完后重新双击即可。 |
| 双击桌面图标后网页没立刻出来 | 首次启动需要约 5~8 秒加载 63 万条机队库，稍等几秒会自动弹出；想关闭后台服务可双击 `stop-windows.bat`。 |
| 如何独立后台运行或停止服务？ | 双击 `start-tailog-silent.vbs` 可后台静默启动并打开网页，或用 `start-tailog.ps1 -NoBrowser` 配合系统计划任务常驻；停止服务双击 `stop-windows.bat`。 |
| 怎么更新软件？ | 重新下载新版覆盖，或运行 `git pull` 后执行 `npm run build` 并重启服务。 |
| 3000 端口被占用 | 用记事本打开目录里的 `.env`，把 `PORT="3000"` 改成 `PORT="3001"` 后重启。 |
| 开启 Firebase 后 Google 登录报 `unauthorized-domain` | 到 Firebase 控制台 `Authentication → Settings → Authorized domains` 添加 `localhost` 和 `127.0.0.1`，详见 [docs/FIREBASE_SETUP.md](docs/FIREBASE_SETUP.md)。 |

## License

MIT
