import { createHmac } from "node:crypto";

export type CnImChannelProvider = "wecom" | "dingtalk" | "wechat" | "qq";

export interface CnImChannelConfig {
  provider: CnImChannelProvider;
  name: string;
  webhookUrl?: string | null;
  appId?: string | null;
  corpId?: string | null;
  agentId?: string | null;
  secret?: string | null;
}

export interface CnImVerificationResult {
  valid: boolean;
  error?: string;
}

export function verifyCnImChannelConfig(config: CnImChannelConfig): CnImVerificationResult {
  if (!config.name.trim()) {
    return { valid: false, error: "渠道名称不能为空。" };
  }
  switch (config.provider) {
    case "wecom":
      if (!config.webhookUrl?.trim() && !(config.corpId?.trim() && config.agentId?.trim() && config.secret?.trim())) {
        return {
          valid: false,
          error: "企业微信需要配置群机器人 Webhook URL，或填写 CorpID + AgentID + Secret。",
        };
      }
      return { valid: true };
    case "dingtalk":
      if (!config.webhookUrl?.trim() && !(config.appId?.trim() && config.secret?.trim())) {
        return {
          valid: false,
          error: "钉钉需要配置机器人 Webhook URL，或填写 AppKey + AppSecret。",
        };
      }
      return { valid: true };
    case "wechat":
      if (!config.appId?.trim() || !config.secret?.trim()) {
        return {
          valid: false,
          error: "微信接入需要配置 AppID 与 AppSecret（公众号/服务号或开放平台）。",
        };
      }
      return { valid: true };
    case "qq":
      if (!config.appId?.trim() || !config.secret?.trim()) {
        return {
          valid: false,
          error: "QQ 机器人需要配置 AppID 与 AppSecret（QQ 开放平台）。",
        };
      }
      return { valid: true };
  }
}

export function signDingTalkWebhook(webhookUrl: string, secret: string, timestampMs = Date.now()): string {
  const stringToSign = `${timestampMs}\n${secret}`;
  const signature = createHmac("sha256", secret).update(stringToSign, "utf8").digest("base64");
  const separator = webhookUrl.includes("?") ? "&" : "?";
  return `${webhookUrl}${separator}timestamp=${timestampMs}&sign=${encodeURIComponent(signature)}`;
}

export function buildImMessagePayload(provider: CnImChannelProvider, text: string): Record<string, unknown> {
  switch (provider) {
    case "wecom":
      return { msgtype: "markdown", markdown: { content: text } };
    case "dingtalk":
      return { msgtype: "markdown", markdown: { title: "Rakazo 工作空间通知", text } };
    case "wechat":
      return { msgtype: "text", text: { content: text } };
    case "qq":
      return { content: text, msg_type: 0 };
  }
}

export async function testCnImChannel(
  config: CnImChannelConfig,
  sampleText = "Rakazo 工作空间连接测试成功。",
  fetchImpl: typeof fetch = fetch,
): Promise<{ ok: boolean; message: string }> {
  const check = verifyCnImChannelConfig(config);
  if (!check.valid) {
    return { ok: false, message: check.error ?? "渠道配置不完整。" };
  }

  if (config.webhookUrl?.trim()) {
    const targetUrl =
      config.provider === "dingtalk" && config.secret?.trim()
        ? signDingTalkWebhook(config.webhookUrl.trim(), config.secret.trim())
        : config.webhookUrl.trim();
    try {
      const response = await fetchImpl(targetUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(buildImMessagePayload(config.provider, sampleText)),
      });
      if (!response.ok) {
        return { ok: false, message: `Webhook 推送失败（HTTP ${response.status}）` };
      }
      return { ok: true, message: `${config.name} Webhook 测试消息已发送。` };
    } catch (error) {
      return {
        ok: false,
        message: error instanceof Error ? error.message : "Webhook 网络请求失败",
      };
    }
  }

  if (config.provider === "qq" && config.appId && config.secret) {
    try {
      const response = await fetchImpl("https://bots.qq.com/app/getAppAccessToken", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ appId: config.appId.trim(), clientSecret: config.secret.trim() }),
      });
      if (!response.ok) {
        return { ok: false, message: `QQ 开放平台鉴权失败（HTTP ${response.status}）` };
      }
      return { ok: true, message: "QQ 机器人凭证校验通过。" };
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : "无法访问 QQ 开放平台" };
    }
  }

  return { ok: true, message: `${config.name} 配置校验通过，已就绪。` };
}
