import { Trans, useLingui } from "@lingui/react/macro";
import type { McpServer } from "@rakazo/contracts";
import { CATALOG_SEARCH_QUERY_MAX_LENGTH } from "@rakazo/contracts";
import {
  addedMcpEndpoints,
  browseMcpPresets,
  catalogMcpServers,
  presetAuth,
  publicMcpCatalogQuery,
} from "@rakazo/core";
import { Button, Empty, EmptyDescription, Input, Spinner } from "@rakazo/ui-web";
import { useQuery } from "@tanstack/react-query";
import { Search } from "lucide-react";
import { useState } from "react";
import { Notice } from "../../../components/Notice";
import { SettingsGroup, SettingsRow } from "../../../components/settings/SettingsRows";
import { useSpaceQueries } from "../../../lib/query/query";

export interface McpOffer {
  name: string;
  endpoint: string;
  auth: "none" | "oauth" | "bearer" | "header" | undefined;
  headerName?: string;
  description?: string;
}

export function McpMarket({
  ready,
  servers,
  onChoose,
  onOpen,
}: {
  ready: boolean;
  servers: McpServer[];
  onChoose: (offer: McpOffer) => void;
  onOpen: (server: McpServer) => void;
}) {
  const { t } = useLingui();
  const queries = useSpaceQueries();
  const [term, setTerm] = useState("");
  const [requested, setRequested] = useState<string | null>(null);
  const search = publicMcpCatalogQuery(term, requested);
  const presets = useQuery(queries.capabilities.sourcePresets.queryOptions());
  const installed = useQuery(queries.capabilities.list.queryOptions());
  const remote = useQuery({
    ...queries.capabilities.catalogSearch.queryOptions({ input: search.input }),
    enabled: search.requested,
    retry: false,
  });
  const endpoints = addedMcpEndpoints(installed.data ?? [], servers);
  const builtIn = browseMcpPresets(presets.data ?? [], term, { catalogEmpty: true });
  const matches = search.requested ? catalogMcpServers(remote.data?.results ?? []) : [];
  const methods = { oauth: "OAuth", header: t`请求头`, bearer: t`访问令牌`, none: t`无需认证` };
  function row(offer: McpOffer) {
    const existing = servers.find(
      (server) => server.endpoint === offer.endpoint && !server.accountOfId,
    );
    const auth = offer.auth ? methods[offer.auth] : t`认证方式待确认`;
    return (
      <SettingsRow
        key={offer.endpoint || offer.name}
        label={offer.name}
        description={
          <>
            {offer.description ? (
              <span className="block line-clamp-2">{offer.description}</span>
            ) : null}
            <span className="flex flex-wrap gap-x-3">
              {offer.endpoint ? <span>{new URL(offer.endpoint).hostname}</span> : null}
              <span>Streamable HTTP</span>
              <span>{auth}</span>
            </span>
          </>
        }
        control={
          existing ? (
            <Button size="sm" variant="secondary" onClick={() => onOpen(existing)}>
              <Trans>打开配置</Trans>
            </Button>
          ) : endpoints.has(offer.endpoint) ? (
            <span className="text-body-sm text-muted-foreground">
              <Trans>已安装</Trans>
            </span>
          ) : (
            <Button
              size="sm"
              variant="secondary"
              disabled={!ready || !installed.isSuccess || installed.isFetching}
              onClick={() => onChoose(offer)}
            >
              <Trans>配置连接</Trans>
            </Button>
          )
        }
      />
    );
  }
  return (
    <div className="space-y-5">
      <form
        className="flex flex-wrap gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          if (!search.eligible || remote.isFetching) return;
          if (search.requested) void remote.refetch();
          else setRequested(term.trim());
        }}
      >
        <Input
          type="search"
          className="min-w-32 flex-1"
          value={term}
          aria-label={t`搜索 MCP 市场`}
          placeholder={t`搜索服务名称`}
          maxLength={CATALOG_SEARCH_QUERY_MAX_LENGTH}
          onChange={(event) => {
            setTerm(event.target.value);
            setRequested(null);
          }}
        />
        <Button type="submit" variant="secondary" disabled={!search.eligible || remote.isFetching}>
          <Search />
          <Trans>搜索公共目录</Trans>
        </Button>
      </form>
      {presets.isPending || installed.isPending || remote.isFetching ? (
        <Spinner aria-label={t`正在读取市场`} />
      ) : null}
      {presets.isError || installed.isError ? (
        <Notice tone="error">
          {installed.isError ? t`无法核对已安装的服务。` : t`无法读取内置目录。`}
          <Button
            variant="text"
            onClick={() => {
              void presets.refetch();
              void installed.refetch();
            }}
          >
            <Trans>重试</Trans>
          </Button>
        </Notice>
      ) : null}
      {search.requested && (remote.isError || remote.data?.enabled === false) ? (
        <Notice tone="warning">
          <Trans>公共目录暂不可用，可继续使用内置服务。</Trans>
        </Notice>
      ) : null}
      {matches.length ? (
        <SettingsGroup title={t`公共目录`}>
          {matches.map(({ name, source, auth }) =>
            row({
              name,
              endpoint: source,
              auth: auth?.type,
              headerName: auth?.headerName ?? undefined,
            }),
          )}
        </SettingsGroup>
      ) : null}
      {builtIn.length ? (
        <SettingsGroup title={t`内置服务`}>
          {builtIn.map((item) =>
            row({
              name: item.name,
              description: item.description,
              endpoint: item.url ?? item.defaultUrl ?? "",
              auth: presetAuth(item),
            }),
          )}
        </SettingsGroup>
      ) : null}
      {presets.isSuccess && !remote.isFetching && !builtIn.length && !matches.length ? (
        <Empty>
          <EmptyDescription>
            <Trans>没有匹配的服务</Trans>
          </EmptyDescription>
        </Empty>
      ) : null}
    </div>
  );
}
