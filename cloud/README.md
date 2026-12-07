# Tasty Catering 共享云端版（Cloudflare + Supabase）设置说明

这一版不需要 Claude 账号：
- 网页放在 **Cloudflare Pages**（免费）
- 资料放在 **Supabase**（免费）
- AI 用你自己的 **API Key**，Key 存在 Supabase 服务器上，员工看不到

所有员工用自己的 Email 和密码登入，看到的是同一份资料，改动会即时同步到每台手机和电脑。

整个设置大约需要 30–45 分钟，只需要做一次。

---

## 第 1 步：建立 Supabase 项目（资料库）

1. 打开 https://supabase.com ，用店里的 Gmail 注册并登入。
2. 点 **New project**：
   - 名字：`tasty-catering`
   - Database password：设一个强密码，记下来（平时用不到）
   - Region：选 **Southeast Asia (Singapore)**，离马来西亚最近
3. 等 1–2 分钟，项目建好。
4. 左边菜单点 **SQL Editor** → **New query**，把 `supabase/setup.sql` 的全部内容贴进去。
5. **先改一处**：找到 `admin@example.com`，换成你自己登入用的 Email。这样你就是管理员。
6. 按 **Run**，看到 “Success” 就完成了。

## 第 2 步：设置员工登入

1. 左边 **Authentication** → **Sign In / Providers**（或 Settings），把 **Allow new users to sign up** 关掉。这样陌生人不能自己注册。
2. **Authentication** → **Users** → **Add user** → **Create new user**：
   - 填员工的 Email 和一个初始密码（至少 8 位）
   - 勾选 **Auto Confirm User**
3. 每个员工重复一次，包括你自己。员工登入后可以在「设置」里改自己的密码。
4. 员工离职：在这里删除他的账号，他就不能再登入。

### 管理员和员工的分别

| | 管理员 | 员工 |
|---|---|---|
| 看订单（含价钱）、通知、用品清单 | ✓ | ✓（看不到成本、营业额、利润） |
| 录入采购、拍收据给 AI 读 | ✓ | ✓ |
| 新订单、改订单、打印文件 | ✓ | ✗ |
| 配方、成本利润、每月报表、设置 | ✓ | ✗ |

没有特别设定的账号都是**员工**。要多加一个管理员，在 SQL Editor 执行（换成他的 Email）：

    insert into public.staff_roles (email, role) values (lower('someone@gmail.com'), 'admin')
      on conflict (email) do update set role = 'admin';

服务器也会挡住员工修改订单、配方和设置，不只是界面上隐藏。

成本和利润不是存好的数字，是网页用配方和采购记录即时算出来的，员工的网页不会算也不会显示。

### 每位管理员自己的电子签名

每位管理员登入后，到「设置 → 我的签名」画或上传自己的签名，填上名字，再按「保存设置」。之后谁登入、谁打印，文件上就签谁的名，别人用不到你的签名。

## 第 3 步：AI 功能（把 Key 放在服务器）

1. 先到 AI 公司申请 API Key：
   - OpenAI（ChatGPT）：https://platform.openai.com → API keys
   - Google Gemini：https://aistudio.google.com → Get API key
   - 建议同时在那边设一个**每月用量上限**（例如 USD 5）。
2. 回到 Supabase，左边 **Edge Functions** → **Deploy a new function** → **Via Editor**：
   - 名字填 `ai`
   - 把 `supabase/functions/ai/index.ts` 的全部内容贴进去，按 **Deploy**
   - 保持 **Verify JWT** 开着，只有登入的员工能用 AI。
3. **Edge Functions** → **Secrets**，加这几个：
   - `AI_PROVIDER` = `openai`（或 `gemini`、`anthropic`）
   - `AI_KEY` = 你的 API Key
   - `AI_MODEL` = 可以不填，用预设模型。以后 AI 公司改了模型名称，再填新名称。

## 订单自动进 Google 日历（可选）

1. Supabase 左边 **Edge Functions** → **Deploy a new function** → **Via Editor**：
   - 名字填 `calendar`
   - 把 GitHub 里 `supabase/functions/calendar/index.ts` 的全部内容贴进去 → **Deploy**
   - 部署好后进这个 function 的 **Details**，把 **Verify JWT** 关掉（Google 日历不能登入，靠链接里的密码保护）→ Save。
2. 打开订单系统 → **设置** → 「日历订阅」→ **生成订阅链接** → **复制**。
3. 电脑打开 Google 日历 → 左边「其他日历」旁的 **＋** → **通过网址添加** → 贴上链接 → **添加日历**。
   - 新增或修改的订单会自动出现。Google 每隔几个小时才更新一次（由 Google 决定），急的订单可以手动加。
   - 员工用同一条链接订阅即可（日历里没有价格）。不要公开分享这条链接；要作废就按「换新链接」。

## 第 4 步：把资料库地址填进网页

1. Supabase 左边 **Project Settings** → **API**（或 Data API），找到：
   - **Project URL**（像 `https://abcd1234.supabase.co`）
   - **anon / publishable key**（一长串）。这个 Key 可以公开，真正保护资料的是登入和第 1 步的权限设定。
2. 打开 GitHub 上的 `cloud/config.js`，按铅笔图标编辑，把这两样贴进去，然后 Commit。
   - 不想自己改也可以：把这两样发给 Claude，让它帮你改。

## 第 5 步：放上网（Cloudflare Pages）

1. 打开 https://dash.cloudflare.com ，注册并登入。
2. **Workers & Pages** → **Create** → **Pages** → **Connect to Git**，授权 GitHub，选 `tasty-catering` 仓库。
3. 设定：
   - Production branch：`main`
   - Build command：留空
   - Build output directory：`cloud`
4. 按 **Save and Deploy**。完成后会得到一个网址，例如 `tasty-catering.pages.dev`。
5. 以后 GitHub 有更新，网站会自动跟着更新。

### 用你自己的域名（可选）

在 Cloudflare Pages 项目里点 **Custom domains** → **Set up a custom domain**，输入一个子域名，例如 `admin.你的域名.com`：
- 如果你的域名本来就在 Cloudflare 管理，它会自动设定。
- 如果在别家（例如 Exabytes、GoDaddy），按 Cloudflare 显示的指示，到那边加一条 **CNAME** 记录。

用子域名不会影响你现在的点餐网站。

## 第 6 步：把旧资料搬过来

1. 在现在的 Claude 版本：「设置 → 备份 → 导出备份」，得到一个 `.json` 文件。
2. 用自己的账号登入新网址：「设置 → 备份 → 导入备份」，选那个文件。
3. 打开订单、配方，检查一下资料都在。

---

## 费用

| 项目 | 费用 |
|---|---|
| Cloudflare Pages | 免费 |
| Supabase 免费版 | 免费（500MB 资料，远远够用；连续一星期没人用会暂停，再打开就恢复） |
| 域名 | 用你现有的，不另外收费 |
| AI | 按用量收费，最便宜的模型每月约 RM1 以内，较准的模型约 RM5–10 |

## 以后改程序

主程序是仓库根目录的 `index.html`。改完以后执行：

    python3 cloud/build.py

再把改动推到 GitHub，Cloudflare 会自动更新网站。
