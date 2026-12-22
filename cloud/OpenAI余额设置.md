# OpenAI 余额提醒：设置步骤

做好以后，左边菜单最下面会固定显示「OpenAI 余额（约）」（手机按 ☰ 打开菜单），低于你设的金额时，首页会出现提醒。只有管理员看得到。

OpenAI 没有开放「剩余余额」给其他系统读取，只开放「每天用了多少钱」。所以做法是：你填一次现在的余额，系统之后自动扣掉用量。

只需要做一次，大约 5–10 分钟，请用**电脑**做。先 merge 这次的 PR，再照顺序做。

---

## A. OpenAI：建立一个只能「看」的 Admin key

1. 打开 https://platform.openai.com/settings/organization/admin-keys ，用付钱的那个 OpenAI 账号登入（要是 Owner）。
2. 按 **Create new admin key**。
3. 名字填 `Tasty balance`，**Permissions 选 Read only**。
4. 建立后马上复制（`sk-admin-` 开头），它只显示一次。

这个 Key 跟原来的 `AI_KEY` 不同，两个都要留着。请不要把 Key 发给任何人，也不要贴在聊天里。

## B. Supabase：加入 Key

1. 打开 https://supabase.com/dashboard/project/ampvxotudslxdugegpqt/functions/secrets
2. 新增一个：
   - Name：`OPENAI_ADMIN_KEY`
   - Value：刚才复制的 Key
3. 按 **Save**。

## C. Supabase：更新 admin 功能

1. 打开 https://supabase.com/dashboard/project/ampvxotudslxdugegpqt/functions/admin/code
2. 删掉编辑框里原来的内容，把 `supabase/functions/admin/index.ts` 的全部内容贴进去 → **Deploy**。

其他设定（日历、员工账号）不会受影响。

## D. 在订单系统填余额

1. 用管理员账号登入，到 **设置 → 账号和备份**，找到「OpenAI 余额」。
2. 按「打开 OpenAI 余额页」，看现在的余额。
3. 按「填写余额」，填那个数字，再填低于多少要提醒（预设 US$2）。

---

## 平时怎么用

- **充值以后**：按「更新余额」，填 OpenAI 网页上的新余额。不填的话，系统不知道你充了值。
- 数字是大约：OpenAI 的用量会迟一点才更新。觉得不准，就重新填一次。
- 算的是整个 OpenAI 账号的用量，包括其他用同一个账号的程序。
- OpenAI 的余额会过期（以 OpenAI 网页显示为准），过期的部分系统不会知道。
- 余额真的用完时，AI 功能会直接说明「AI 余额已用完，或达到用量上限」。
