import type {
  AnyContractProcedure,
  InferContractRouterInputs,
  InferContractRouterOutputs,
} from "@orpc/contract";
import { accountRpc } from "../account/account-rpc.js";
import { artifactsRpc } from "../artifacts/artifacts-rpc.js";
import { coordinationRpc } from "../artifacts/coordination-rpc.js";
import { billingRpc } from "../billing/billing-rpc.js";
import { botsRpc } from "../bots/bots-rpc.js";
import { serverRpc } from "../clients/server-rpc.js";
import { computersRpc } from "../computers/computers-rpc.js";
import { devicesRpc } from "../devices/devices-rpc.js";
import { externalSyncRpc } from "../integrations/external-sync-rpc.js";
import { n8nRpc } from "../integrations/n8n-rpc.js";
import { integrationsRpc } from "../integrations/integrations-rpc.js";
import { meetingCalendarRpc } from "../meetings/calendar.js";
import { meetingsRpc } from "../meetings/meetings.js";
import { modelsRpc } from "../models/models-rpc.js";
import { phoneCallsRpc } from "../phone-calls/phone-calls.js";
import { routinesRpc } from "../routines/routines-rpc.js";
import { runsRpc } from "../runs/runs-rpc.js";
import { skillsRpc } from "../skills/skills-rpc.js";
import { importExportRpc } from "../spaces/import-export-rpc.js";
import { inspectionRemediationRpc } from "../spaces/inspection-remediation-rpc.js";
import { inspectionsRpc } from "../spaces/inspections-rpc.js";
import { learningAssetsRpc } from "../spaces/learning-assets-rpc.js";
import { learningEvolutionRpc } from "../spaces/learning-evolution-rpc.js";
import { learningRolloutRpc } from "../spaces/learning-rollout-rpc.js";
import { learningRpc } from "../spaces/learning-rpc.js";
import { spacesRpc } from "../spaces/spaces-rpc.js";
import { threadsRpc } from "../threads/threads-rpc.js";

export type AppContract = typeof accountRpc &
  typeof billingRpc &
  typeof spacesRpc &
  typeof learningRpc &
  typeof learningAssetsRpc &
  typeof learningEvolutionRpc &
  typeof learningRolloutRpc &
  typeof inspectionsRpc &
  typeof inspectionRemediationRpc &
  typeof serverRpc &
  typeof computersRpc &
  typeof devicesRpc &
  typeof modelsRpc &
  typeof botsRpc &
  typeof threadsRpc &
  typeof meetingsRpc &
  typeof meetingCalendarRpc &
  typeof phoneCallsRpc &
  typeof routinesRpc &
  typeof coordinationRpc &
  typeof artifactsRpc &
  typeof skillsRpc &
  typeof integrationsRpc &
  typeof externalSyncRpc &
  typeof n8nRpc &
  typeof importExportRpc &
  typeof runsRpc;

export const appContract: AppContract = {
  ...accountRpc,
  ...billingRpc,
  ...spacesRpc,
  ...learningRpc,
  ...learningAssetsRpc,
  ...learningEvolutionRpc,
  ...learningRolloutRpc,
  ...inspectionsRpc,
  ...inspectionRemediationRpc,
  ...serverRpc,
  ...computersRpc,
  ...devicesRpc,
  ...modelsRpc,
  ...botsRpc,
  ...threadsRpc,
  ...meetingsRpc,
  ...meetingCalendarRpc,
  ...phoneCallsRpc,
  ...routinesRpc,
  ...coordinationRpc,
  ...artifactsRpc,
  ...skillsRpc,
  ...integrationsRpc,
  ...externalSyncRpc,
  ...n8nRpc,
  ...importExportRpc,
  ...runsRpc,
};

type ProcedurePaths<Router, Prefix extends string = ""> = {
  [Key in keyof Router & string]: Router[Key] extends AnyContractProcedure
    ? `${Prefix}${Key}`
    : ProcedurePaths<Router[Key], `${Prefix}${Key}/`>;
}[keyof Router & string];

type AtPath<Tree, Path extends string> = Path extends `${infer Head}/${infer Rest}`
  ? Head extends keyof Tree
    ? AtPath<Tree[Head], Rest>
    : never
  : Path extends keyof Tree
    ? Tree[Path]
    : never;

/** A procedure's URL path under `/rpc/`, such as `bots/list`. */
export type RpcPath = ProcedurePaths<AppContract>;
type RpcInputs = { [Path in RpcPath]: AtPath<InferContractRouterInputs<AppContract>, Path> };
type RpcOutputs = { [Path in RpcPath]: AtPath<InferContractRouterOutputs<AppContract>, Path> };
export type RpcInput<Path extends RpcPath> = RpcInputs[Path];
export type RpcOutput<Path extends RpcPath> = RpcOutputs[Path];
