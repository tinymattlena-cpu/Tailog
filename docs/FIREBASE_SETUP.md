# Firebase 与 Google 账号登录配置教程（可选）

> **提示**：如果你只在单台电脑上使用 Tailog，**完全不需要配置 Firebase**——Tailog 默认使用本机浏览器 IndexedDB 存储全部归档记录，开箱即用。
> 仅当你希望启用 **Google 账号登录** 并实现**多设备云端同步**时，再按以下 5 步配置你自己的免费 Firebase 项目（Spark 免费套餐足够个人长期使用）。

---

## 第 1 步：创建 Firebase 项目

1. 打开 [Firebase Console](https://console.firebase.google.com/) 并使用你的 Google 账号登录。
2. 点击 **Add project（添加项目）**，输入项目名称（例如 `my-tailog`），其余保持默认完成创建。

---

## 第 2 步：开启 Google 账号登录并添加授权域名

1. 在左侧菜单点击 **Build → Authentication**，点击 **Get started**。
2. 切换到 **Sign-in method** 标签，点击 **Google**：
   - 打开 **Enable** 开关；
   - 选择 **Project support email**（你的邮箱）；
   - 点击 **Save**。
3. **关键步骤（避免 `auth/unauthorized-domain` 报错）**：
   - 切换到 **Authentication → Settings → Authorized domains**；
   - 确认 `localhost` 已在列表中，同时建议点击 **Add domain** 添加 `127.0.0.1`；
   - 如果你把 Tailog 部署到了公网域名（例如 `tailog.example.com`），也必须把该域名加到这里。

---

## 第 3 步：创建 Cloud Firestore 数据库并部署安全规则

1. 在左侧菜单点击 **Build → Firestore Database**，点击 **Create database**。
2. 选择离你较近的区域（如 `asia-east1` / `asia-northeast1`），先选择 **Start in production mode** 创建数据库。
3. 创建完成后，切换到顶部的 **Rules（规则）** 标签页：
   - 打开本仓库根目录的 [`firestore.rules`](../firestore.rules)，**完整复制里面的规则内容**，粘贴覆盖到 Firebase Console 的规则编辑器中；
   - 点击 **Publish（发布）**。
   > 该安全规则已严格限制：每位用户仅能读写自己 `ownerUid` 名下的照片记录，并校验字段类型与大小上限，保障数据安全。

---

## 第 4 步：获取 Web 应用配置并写入 Tailog

1. 点击左侧顶部齿轮图标 → **Project settings（项目设置）**。
2. 滑到底部 **Your apps**，点击 **`</>` (Web)** 图标注册一个 Web 应用（名称填 `Tailog Web` 即可，无需勾选 Hosting）。
3. 复制页面给出的 `firebaseConfig` 字段，任选以下**两种方式之一**填入 Tailog：

### 方式 1：使用 `firebase-applet-config.json`（推荐）
1. 在项目根目录复制模板文件：
   ```bash
   cp firebase-applet-config.example.json firebase-applet-config.json
   ```
2. 将你的真实配置填入 `firebase-applet-config.json`：
   ```json
   {
     "apiKey": "AIzaSy...",
     "authDomain": "my-tailog.firebaseapp.com",
     "projectId": "my-tailog",
     "storageBucket": "my-tailog.firebasestorage.app",
     "messagingSenderId": "123456789012",
     "appId": "1:123456789012:web:abcdef1234567890",
     "firestoreDatabaseId": "(default)"
   }
   ```
   > 该文件已被加入 `.gitignore`，不会误上传到 Git 仓库。

### 方式 2：使用 `.env` 环境变量
在 `.env` 文件末尾填写：
```env
VITE_FIREBASE_API_KEY="AIzaSy..."
VITE_FIREBASE_AUTH_DOMAIN="my-tailog.firebaseapp.com"
VITE_FIREBASE_PROJECT_ID="my-tailog"
VITE_FIREBASE_STORAGE_BUCKET="my-tailog.firebasestorage.app"
VITE_FIREBASE_MESSAGING_SENDER_ID="123456789012"
VITE_FIREBASE_APP_ID="1:123456789012:web:abcdef1234567890"
VITE_FIREBASE_DATABASE_ID="(default)"
```

---

## 第 5 步：重新构建并启动

修改 Firebase 配置后，需要重新构建一次前端使配置生效：

```bash
npm run build
```

随后双击 `start-windows.bat`（或运行 `./start-mac-linux.sh`）重启服务，刷新 `http://localhost:3000` 即可看到右上角的 **「Google 登录同步」** 按钮。

---

## 常见登录问题排查

1. **`Firebase: Error (auth/unauthorized-domain)`**
   - 检查浏览器地址栏是 `localhost:3000` 还是 `127.0.0.1:3000`，确保该主机名已添加到 Firebase Console → Authentication → Settings → Authorized domains。
2. **弹窗一闪而过或被拦截（`auth/popup-blocked`）**
   - Tailog 已内置弹窗失败自动降级重定向登录；也可在浏览器地址栏右侧允许 `localhost:3000` 弹出窗口。
   - 中国大陆网络环境访问 Google 登录弹窗需确保浏览器可正常连接 `accounts.google.com` 与 `*.firebaseapp.com`。
3. **登录后提示 `Missing or insufficient permissions`**
   - 检查是否已把仓库根目录的 `firestore.rules` 发布到 Firestore Rules，且你的 Google 账号邮箱处于已验证状态。
   - 如果创建 Firestore 时使用了非默认数据库名称，请确认 `firestoreDatabaseId` 填写正确（默认数据库为 `"(default)"`）。
