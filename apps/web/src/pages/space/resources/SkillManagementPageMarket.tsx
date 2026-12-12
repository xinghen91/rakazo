import { Trans, useLingui } from "@lingui/react/macro";
import type { CapabilityInstall, Space } from "@rakazo/contracts";
import {
  ClientError,
  filterSkillDirectoryResults,
  installedPluginSelection,
  pluginSkillCount,
  skillDirectoryQuery,
  skillPacks,
} from "@rakazo/core";
import {
  Button,
  Disclosure,
  Empty,
  EmptyTitle,
  Field,
  FieldError,
  FieldLabel,
  Input,
  SectionHeading,
  Spinner,
  Tabs,
  TabsList,
  TabsTrigger,
  toast,
} from "@rakazo/ui-web";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";
import { Link } from "react-router-dom";
import type { PluginSelection } from "../../../components/integrations/plugin-marketplace";
import {
  PluginDetail,
  PluginRow,
  pluginSelection,
} from "../../../components/integrations/plugin-marketplace";
import { Notice } from "../../../components/Notice";
import { OverlayDialog } from "../../../components/OverlayDialog";
import { useSave, useSpaceQueries } from "../../../lib/query/query";
import { errorText } from "../../../lib/query/user-error";
import type { MarketVisit } from "./MarketplacePageLinks";

type MarketView = "browse" | "installed" | "existing";

export function SkillMarketDialog({
  visit,
  space,
  installs,
  installId,
  onClose,
  onOpen,
}: {
  visit?: MarketVisit;
  space: Space;
  installs: CapabilityInstall[];
  installId?: string;
  onClose: () => void;
  onOpen: (skillId: string) => void;
}) {
  const { t } = useLingui();
  const queries = useSpaceQueries();
  const client = useQueryClient();
  const field = useId();
  const addLabel = t`Add`;
  const [view, setView] = useState<MarketView>(installId ? "installed" : "browse");
  const [query, setQuery] = useState(visit?.query ?? "");
  const [review, setReview] = useState(Boolean(visit?.pack || visit?.directory || visit?.install));
  const [term, setTerm] = useState("");
  const [link, setLink] = useState("");
  const [selection, setSelection] = useState<PluginSelection | null>(() => {
    const install = !visit && installs.find((item) => item.id === installId);
    return install ? installedPluginSelection(install, []) : null;
  });
  const browsing = view === "browse" && !selection;
  const catalog = useQuery({
    ...queries.marketplace.catalog.queryOptions({ input: { query: "" } }),
    enabled: browsing,
    refetchOnMount: "always",
    retry: false,
  });
  const search = skillDirectoryQuery(query, term);
  const directory = useQuery({
    ...queries.marketplace.skillDirectorySearch.queryOptions({ input: { query: search.term } }),
    enabled: browsing && search.requested,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    retry: false,
  });
  const items = useQuery({
    ...queries.availability.items.queryOptions(),
    enabled: view === "existing",
  });
  const skills = useQuery(queries.agentSkills.list.queryOptions());
  const installed = useQuery(queries.capabilities.list.queryOptions());
  const refreshKeys = [
    queries.capabilities.key(),
    queries.agentSkills.key(),
    queries.availability.items.key(),
  ];
  const add = useSave({
    save: async (skillId: string, rpc) => {
      const item = (await rpc.availability.items()).find(
        (row) => row.kind === "skill" && row.id === skillId,
      );
      if (!item) throw new ClientError("NOT_FOUND", t`此技能已不可用。`);
      if (!item.availability.allSpaces && !item.availability.spaceIds.includes(space.id)) {
        await rpc.availability.set({
          kind: "skill",
          id: skillId,
          allSpaces: false,
          spaceIds: [...item.availability.spaceIds, space.id],
        });
      }
      return skillId;
    },
    stale: refreshKeys,
    failed: t`无法添加已有技能`,
    onSaved: (skillId) => {
      toast.success(t`技能已添加到 ${space.name}`);
      onOpen(skillId);
    },
  });
  const entries = catalog.data?.entries ?? [];
  const packs = skillPacks(entries, query);
  const sources = new Set(packs.map(({ installedSource }) => installedSource.toLowerCase()));
  const external = search.requested
    ? filterSkillDirectoryResults(directory.data?.results ?? [], sources)
    : [];
  const sets = installs.filter((install) => pluginSkillCount(install) !== 0);
  const entry = catalog.isSuccess
    ? entries.find((item) => !item.hasConnector && item.id === visit?.pack)
    : undefined;
  const result =
    directory.isSuccess && search.eligible
      ? directory.data.results.find((item) => item.id === visit?.directory)
      : undefined;
  const offer = entry
    ? pluginSelection(entry)
    : result
      ? {
          name: result.name,
          description: result.repository,
          source: result.source,
          installedSource: result.source,
        }
      : undefined;
  const existing = sets.find((item) =>
    installId
      ? item.id === installId
      : item.source.toLowerCase() === offer?.installedSource.toLowerCase(),
  );
  const reviewed = existing ? installedPluginSelection(existing, entries) : offer;
  const needle = query.trim().toLocaleLowerCase();
  const matches = sets.filter(({ name, version }) =>
    [name, version].some((value) => value?.toLocaleLowerCase().includes(needle)),
  );
  const available = (items.data ?? []).filter(
    (item) =>
      item.kind === "skill" &&
      !item.availability.allSpaces &&
      !item.availability.spaceIds.includes(space.id) &&
      item.name.toLocaleLowerCase().includes(needle),
  );
  const selected =
    selection &&
    sets.find((install) =>
      selection.installId
        ? install.id === selection.installId
        : install.source === selection.installedSource,
    );
  const linked = selected
    ? (skills.data ?? []).filter((skill) => skill.installId === selected.id)
    : [];
  const validLink = /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/?(?:#[\w./-]+)?$/i.test(link.trim());
  function row(pack: PluginSelection) {
    const installedPack = sets.find(
      (install) => install.source.toLowerCase() === pack.installedSource.toLowerCase(),
    );
    return (
      <PluginRow
        key={pack.installedSource}
        name={pack.name}
        description={pack.description ?? ""}
        logo={pack.logo}
        category={pack.category}
        site={pack.site}
        fallbackIcon="skill"
        installed={Boolean(installedPack)}
        onOpen={() =>
          setSelection(installedPack ? installedPluginSelection(installedPack, entries) : pack)
        }
      />
    );
  }
  return (
    <OverlayDialog
      title={t`技能市场`}
      description={space.name}
      size="lg"
      onClose={onClose}
      closeDisabled={add.pending}
      testId="skill-market"
    >
      {visit && !add.pending ? (
        <Link to={visit.back} replace className="inline-flex text-body-sm hover:underline">
          <Trans>返回统一市场</Trans>
        </Link>
      ) : null}
      {installed.error ? (
        <Notice tone="error">
          {errorText(installed.error, t`无法核实已安装的技能包`)}{" "}
          <Button variant="text" onClick={() => void installed.refetch()}>
            <Trans>重试</Trans>
          </Button>
        </Notice>
      ) : installed.isPending ? (
        <Spinner aria-label={t`正在核对已安装技能`} />
      ) : review ? (
        installed.isFetching || (visit?.pack && catalog.isFetching) || directory.isFetching ? (
          <Spinner aria-label={t`核对市场来源`} />
        ) : (
          <div className="space-y-4">
            {reviewed ? (
              <>
                <SectionHeading variant="heading">{reviewed.name}</SectionHeading>
                <p className="wrap-anywhere text-body-sm text-muted-foreground">
                  {entry?.registry ?? result?.repository ?? t`已安装的技能包`}
                </p>
                {result ? (
                  <Notice tone="warning">
                    <Trans>外部技能未经审核，请核对仓库和权限。</Trans>
                  </Notice>
                ) : null}
                {!existing ? (
                  <p>{t`请先预览技能和权限，再确认是否安装到 ${space.name}。`}</p>
                ) : null}
                <Button
                  onClick={() => {
                    setSelection(reviewed);
                    setReview(false);
                  }}
                >
                  {existing ? t`查看已安装的技能包` : t`预览技能和权限`}
                </Button>
              </>
            ) : (
              <>
                <Notice tone="warning">
                  <Trans>无法核实原技能包，请重新读取来源或选择其他技能包。</Trans>
                </Notice>
                {visit?.directory && search.eligible ? (
                  <Button variant="secondary" onClick={() => void directory.refetch()}>
                    <Trans>重新搜索外部目录</Trans>
                  </Button>
                ) : (
                  <Button
                    variant="secondary"
                    onClick={() => void (installId ? installed.refetch() : catalog.refetch())}
                  >
                    <Trans>重试</Trans>
                  </Button>
                )}
              </>
            )}
            <Button variant="text" onClick={() => setReview(false)}>
              <Trans>浏览技能包</Trans>
            </Button>
          </div>
        )
      ) : selection ? (
        <div className="space-y-6">
          {visit && !selected ? (
            <p className="text-body-sm text-muted-foreground">{t`核对下方内容后，点击“${addLabel}”确认安装到 ${space.name}。Agent 授权需另行保存。`}</p>
          ) : null}
          <PluginDetail
            key={selection.installId ?? selection.installedSource}
            selection={selection}
            installs={installs}
            servers={[]}
            assigned={new Set()}
            skillsOnly
            onBack={() => setSelection(null)}
            onChanged={async () => {
              await Promise.all(
                refreshKeys.map((queryKey) => client.invalidateQueries({ queryKey })),
              );
              if (selected) {
                const fresh = client.getQueryData(queries.capabilities.list.queryKey());
                if (
                  !fresh?.some(
                    (install) => install.id === selected.id && pluginSkillCount(install) !== 0,
                  )
                ) {
                  setSelection(null);
                  setView("installed");
                }
              }
            }}
          />
          {linked.length ? (
            <section className="space-y-2">
              <SectionHeading variant="label">
                <Trans>打开技能并管理授权</Trans>
              </SectionHeading>
              {linked.map((skill) => (
                <Button
                  key={skill.id}
                  variant="secondary"
                  className="me-2 max-w-full truncate"
                  onClick={() => onOpen(skill.id)}
                >
                  {skill.name}
                </Button>
              ))}
            </section>
          ) : null}
        </div>
      ) : (
        <div className="space-y-4">
          <Tabs
            value={view}
            onValueChange={(next) => {
              setView(next as MarketView);
              setTerm("");
              setQuery("");
            }}
          >
            <TabsList aria-label={t`技能市场分类`}>
              <TabsTrigger value="browse">
                <Trans>市场</Trans>
              </TabsTrigger>
              <TabsTrigger value="installed">
                <Trans>已安装</Trans>
              </TabsTrigger>
              <TabsTrigger value="existing">
                <Trans>其他空间</Trans>
              </TabsTrigger>
            </TabsList>
          </Tabs>
          <div className="flex flex-wrap gap-2">
            <Input
              type="search"
              className="min-w-0 flex-1 basis-48"
              value={query}
              placeholder={t`搜索技能或技能包`}
              aria-label={t`搜索技能或技能包`}
              maxLength={200}
              onChange={(event) => {
                setQuery(event.target.value);
                setTerm("");
              }}
            />
            {browsing && search.eligible ? (
              <Button
                variant="secondary"
                disabled={directory.isFetching}
                onClick={() => (search.requested ? void directory.refetch() : setTerm(search.term))}
              >
                <Trans>搜索 skills.sh</Trans>
              </Button>
            ) : null}
          </div>
          {view === "existing" ? (
            items.isPending ? (
              <Spinner aria-label={t`正在加载已有技能`} />
            ) : items.error ? (
              <Notice tone="error">
                {errorText(items.error, t`无法读取其他空间的技能`)}{" "}
                <Button variant="text" onClick={() => void items.refetch()}>
                  <Trans>重试</Trans>
                </Button>
              </Notice>
            ) : available.length ? (
              available.map((item) => (
                <div key={item.id} className="flex items-center justify-between gap-2">
                  <span className="min-w-0 truncate">{item.name}</span>
                  <Button
                    variant="secondary"
                    disabled={add.pending}
                    onClick={() => add.run(item.id)}
                  >
                    <Trans>添加到此空间</Trans>
                  </Button>
                </div>
              ))
            ) : (
              <Empty>
                <EmptyTitle>
                  <Trans>没有可添加的个人技能</Trans>
                </EmptyTitle>
              </Empty>
            )
          ) : view === "installed" ? (
            matches.length ? (
              matches.map((install) => (
                <PluginRow
                  key={install.id}
                  name={install.name}
                  description={
                    install.organization ? t`组织共享` : (install.version?.slice(0, 12) ?? "")
                  }
                  fallbackIcon="skill"
                  installed
                  onOpen={() => setSelection(installedPluginSelection(install, entries))}
                />
              ))
            ) : (
              <Empty>
                <EmptyTitle>
                  <Trans>未找到已安装的技能包</Trans>
                </EmptyTitle>
              </Empty>
            )
          ) : (
            <>
              <Disclosure summary={t`从 GitHub 导入`}>
                <Field className="mt-3">
                  <FieldLabel htmlFor={field}>
                    <Trans>公开仓库链接</Trans>
                  </FieldLabel>
                  <div className="flex items-center gap-2">
                    <Input
                      type="url"
                      id={field}
                      value={link}
                      maxLength={2048}
                      onChange={(event) => setLink(event.target.value)}
                    />
                    <Button
                      variant="secondary"
                      disabled={!validLink}
                      onClick={() => {
                        const source = link.trim().replace(/\/$/, "");
                        setSelection({
                          source,
                          installedSource: source,
                          name: source.split("/").at(-1)!,
                        });
                      }}
                    >
                      <Trans>预览</Trans>
                    </Button>
                  </div>
                  {link && !validLink ? (
                    <FieldError>
                      <Trans>请输入有效的 GitHub HTTPS 仓库链接。</Trans>
                    </FieldError>
                  ) : null}
                </Field>
              </Disclosure>
              {catalog.error || catalog.data?.unavailableRegistries.length ? (
                <Notice tone="warning">
                  <Trans>部分市场来源暂时不可用。</Trans>{" "}
                  <Button variant="text" onClick={() => void catalog.refetch()}>
                    <Trans>重试</Trans>
                  </Button>
                </Notice>
              ) : null}
              {catalog.isPending || directory.isFetching ? (
                <Spinner aria-label={t`正在搜索技能包`} />
              ) : null}
              {packs.map((pack) => row(pluginSelection(pack)))}
              {search.requested && directory.error ? (
                <Notice tone="error">
                  {errorText(directory.error, t`无法搜索外部目录`)}{" "}
                  <Button variant="text" onClick={() => void directory.refetch()}>
                    <Trans>重试</Trans>
                  </Button>
                </Notice>
              ) : null}
              {external.length ? (
                <Notice tone="warning">
                  <Trans>外部目录结果未经审核，请在安装前核对来源。</Trans>
                </Notice>
              ) : null}
              {external.map((pack) =>
                row({
                  source: pack.source,
                  installedSource: pack.source,
                  name: pack.name,
                  description: pack.repository,
                }),
              )}
              {!packs.length &&
              !external.length &&
              catalog.isSuccess &&
              !directory.isFetching &&
              !directory.error ? (
                <Empty>
                  <EmptyTitle>
                    <Trans>没有匹配的技能包</Trans>
                  </EmptyTitle>
                </Empty>
              ) : null}
            </>
          )}
        </div>
      )}
    </OverlayDialog>
  );
}
