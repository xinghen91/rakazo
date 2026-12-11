import { Trans } from "@lingui/react/macro";
import { ApiKeysSettings } from "../../../components/settings/ApiKeysSettings";
import { SettingsSection } from "./SettingsSection";

/** Personal access tokens for CLI, scripts and external agent automation. */
export function PersonalTokensSettings() {
  return (
    <SettingsSection
      title={<Trans>个人访问令牌</Trans>}
      description={<Trans>创建和管理用于脚本、CLI 和自动化接入的个人 API 密钥。</Trans>}
    >
      <ApiKeysSettings />
    </SettingsSection>
  );
}
