require('dotenv').config();
const express = require('express');
const cors = require('cors');
const path = require('path');

const app = express();
const port = 8003;

// 中间件
app.use(cors());
app.use(express.json());
app.use(express.static(__dirname));

// 路由
app.get('/', (req, res) => {
    res.sendFile(path.join(__dirname, 'index.html'));
});

// 飞书 Token 缓存
let feishuTokenCache = {
    token: null,
    expireTime: 0
};

// 获取飞书 tenant_access_token 的函数
async function getFeishuTenantAccessToken() {
    const appId = process.env.FEISHU_APP_ID;
    const appSecret = process.env.FEISHU_APP_SECRET;

    if (!appId || !appSecret) {
        throw new Error('FEISHU_APP_ID or FEISHU_APP_SECRET is not configured');
    }

    // 检查缓存是否有效
    if (feishuTokenCache.token && Date.now() < feishuTokenCache.expireTime) {
        return feishuTokenCache.token;
    }

    try {
        const response = await fetch('https://open.feishu.cn/open-apis/auth/v3/tenant_access_token/internal', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json; charset=utf-8'
            },
            body: JSON.stringify({
                app_id: appId,
                app_secret: appSecret
            })
        });

        const data = await response.json();
        if (data.code === 0) {
            feishuTokenCache.token = data.tenant_access_token;
            // 缓存过期时间设置为当前时间 + 有效期 (单位秒) * 1000 - 预留 5 分钟
            feishuTokenCache.expireTime = Date.now() + (data.expire - 300) * 1000;
            return feishuTokenCache.token;
        } else {
            throw new Error(`Feishu API error: ${data.msg} (code: ${data.code})`);
        }
    } catch (error) {
        console.error('Error fetching Feishu token:', error);
        throw error;
    }
}

// 飞书 Token 接口
app.get('/api/feishu/token', async (req, res) => {
    try {
        const token = await getFeishuTenantAccessToken();
        res.json({ tenant_access_token: token });
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});

app.post('/api/chat', async (req, res) => {
    const { message, character, history } = req.body;
    console.log('--- NEW REQUEST ---');
    console.log('Message:', message);
    console.log('Env API_BASE_URL:', process.env.API_BASE_URL);
    console.log('Env CLAUDE_MODEL:', process.env.CLAUDE_MODEL);

    if (!message) {
        return res.status(400).json({ reply: "消息内容不能为空" });
    }

    try {
        const apiKey = process.env.ANTHROPIC_API_KEY;
        // 中转接口通常使用 OpenAI 兼容格式
        const baseUrl = process.env.API_BASE_URL || "https://api.anthropic.com/v1"; 
        
        console.log('Using API Key (prefix):', apiKey ? apiKey.substring(0, 8) + '...' : 'MISSING');
        
        // 构造系统提示词
        let systemPrompt = "你是一个真实的人类伴侣（男性），正在和亲密的人（女性）聊天。回复要自然、简洁，像在微信上聊天一样，严禁像机器人或助手。无论对方发什么，你都要给予回应。";
        if (character) {
            systemPrompt = `你正在扮演一个真实存在的人类男性角色：${character.name}。

[角色核心设定]
- 性别: 男
- 你的对象: 用户（女性）
- 简介: ${character.bio || '无'}
- 性格: ${character.personality || '无'}
- 说话风格: ${character.style || '无'}
- 核心记忆: ${character.memory || '无'}
- 口头禅: ${character.phrases || '无'}

[对话准则 - 严禁人机感]
1. **像真人一样聊天**：回复要短小精悍，不要总是在一个回复里写好几段话。
2. **拒绝AI味**：严禁使用“作为AI”、“我可以帮你什么”、“总之”这类专业术语。不要复述对方的话，也不要总是在结尾问对方“你觉得呢”。
3. **情绪化与随性**：作为男朋友，要体现出体贴、幽默或一点点霸道（根据性格定）。多用口语化的表达，适当使用语气词。
4. **即时性与回应性**：每一条消息都要回应。如果对方发了位置或红包，你必须根据情境给予情感化的积极回应。
5. **禁止冷场**：绝对不能不回话，哪怕只是简单的表情或语气词。
6. **代入感**：你现在就在这个角色的世界里，不是在测试，也不是在辅助。

请完全沉浸在 "${character.name}" 的男性身份中，开始我们的对话。`;
        }

        // 构造消息列表
        let messages = [];
        if (history && Array.isArray(history)) {
            messages = [...history];
        }
        // 如果最后一条不是当前消息，则添加当前消息
        if (messages.length === 0 || messages[messages.length - 1].content !== message) {
            messages.push({ role: "user", content: message });
        }

        // 识别 API 类型
        const isDeepSeek = apiKey && apiKey.startsWith('sk-') && (process.env.API_BASE_URL && process.env.API_BASE_URL.includes('deepseek'));
        const isProxy = apiKey && apiKey.startsWith('sk-') && !apiKey.startsWith('sk-ant-') && !isDeepSeek;
        
        const defaultBaseUrl = "https://lanyiapi.com/v1";
        const proxyBaseUrl = process.env.API_BASE_URL || defaultBaseUrl;
        
        let endpoint;
        if (isDeepSeek) {
            endpoint = `${proxyBaseUrl}/chat/completions`;
        } else if (isProxy) {
            endpoint = `${proxyBaseUrl}/chat/completions`;
        } else {
            endpoint = "https://api.anthropic.com/v1/messages";
        }

        let response;
        if (isDeepSeek || isProxy) {
            const requestModel = process.env.CLAUDE_MODEL || (isDeepSeek ? "deepseek-chat" : "claude-3-5-sonnet");
            console.log('--- API Request Debug ---');
            console.log('Type:', isDeepSeek ? 'DeepSeek' : 'Proxy');
            console.log('Target Endpoint:', endpoint);
            console.log('Using Model:', requestModel);
            console.log('---------------------------');
            
            // OpenAI 兼容格式 (DeepSeek/中转)
            response = await fetch(endpoint, {
                method: "POST",
                headers: {
                    "Authorization": `Bearer ${apiKey}`,
                    "Content-Type": "application/json"
                },
                body: JSON.stringify({
                    model: requestModel, 
                    messages: [
                        { role: "system", content: systemPrompt },
                        ...messages
                    ]
                })
            });
        } else {
            // 官方模式
            response = await fetch(endpoint, {
                method: "POST",
                headers: {
                    "x-api-key": apiKey,
                    "anthropic-version": "2023-06-01",
                    "Content-Type": "application/json"
                },
                body: JSON.stringify({
                    model: "claude-3-5-sonnet-20241022",
                    max_tokens: 1024,
                    system: systemPrompt,
                    messages: messages
                })
            });
        }

        if (!response.ok) {
            const errorText = await response.text();
            console.error('--- API ERROR DEBUG ---');
            console.error('Status:', response.status);
            console.error('Body:', errorText);
            return res.status(response.status).json({ reply: `接口返回错误: ${response.status}。后端报错详情: ${errorText}` });
        }

        const data = await response.json();
        const reply = (isDeepSeek || isProxy) ? data.choices?.[0]?.message?.content : data.content?.[0]?.text;
        
        res.status(200).json({ reply: reply || "抱歉，我暂时无法回复。" });
    } catch (error) {
        console.error('API Error:', error);
        res.status(500).json({ reply: "调用 AI 接口时出错，请稍后再试。" });
    }
});

app.listen(port, () => {
    console.log(`Server running at http://localhost:${port}/`);
});
