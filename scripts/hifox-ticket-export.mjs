import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const statusMap = {
  backlog: "todo",
  triage: "todo",
  unstarted: "todo",
  started: "doing",
  completed: "done",
  canceled: "closed",
  duplicate: "closed",
};
const priorityMap = {
  none: "normal",
  lowest: "low",
  low: "low",
  medium: "normal",
  high: "high",
  urgent: "urgent",
};

export function toImportTicket(task) {
  const status = Object.hasOwn(statusMap, task.status?.category)
    ? statusMap[task.status.category]
    : undefined;
  const priority = Object.hasOwn(priorityMap, task.priority)
    ? priorityMap[task.priority]
    : undefined;
  if (!status || !priority) {
    throw new Error(`Unmapped status or priority for ${task.identifier}.`);
  }

  if (
    typeof task.identifier !== "string" ||
    !/^[A-Za-z][A-Za-z0-9]*-[A-Za-z0-9]+$/.test(task.identifier) ||
    typeof task.id !== "string" ||
    !/^[A-Za-z0-9_-]{1,154}$/.test(task.id) ||
    typeof task.title !== "string" ||
    !task.title.trim() ||
    task.title.length > 200 ||
    (task.description != null &&
      (typeof task.description !== "string" || task.description.length > 20_000)) ||
    [task.title, task.description].some((field) => field?.includes("\u0000"))
  ) {
    throw new Error("Source ticket cannot be represented in a Rakazo ticket.");
  }

  return {
    sourceKey: `hifox:${task.id}`,
    sourceRef: task.identifier,
    title: task.title,
    description: task.description ?? null,
    status,
    priority,
    ...(task.status.category === "triage"
      ? {
          triagePending: true,
          triageSnoozedUntil: task.triageSnoozedUntil
            ? new Date(task.triageSnoozedUntil).toISOString()
            : null,
        }
      : {}),
    createdAt: new Date(task.createdAt).toISOString(),
    completedAt:
      (status === "done" || status === "closed") && task.statusChangedAt
        ? new Date(task.statusChangedAt).toISOString()
        : null,
  };
}

// HiFox's task detail exposes the used type and stage, while the public CLI does not
// return the complete space configuration. Keep only source stages observed in the export.
export function exportWorkflows(tasks, tickets) {
  const workflows = new Map();
  for (const [index, task] of tasks.entries()) {
    if (!task.type?.id || !task.status?.id) continue;
    const sourceKey = `hifox:type:${task.type.id}`;
    const key = `hifox:stage:${task.status.id}`;
    const ticket = tickets[index];
    let workflow = workflows.get(sourceKey);
    if (!workflow) {
      workflow = {
        sourceKey,
        settings: {
          name: task.type.name,
          description: "",
          active: true,
          isDefault: false,
          stages: [],
          defaultStage: key,
          fields: [],
        },
      };
      workflows.set(sourceKey, workflow);
    }
    if (!workflow.settings.stages.some((stage) => stage.key === key)) {
      workflow.settings.stages.push({ key, name: task.status.name, category: ticket.status });
      if (ticket.status === "todo") workflow.settings.defaultStage = key;
    }
    ticket.workflow = { sourceKey, stageKey: key };
  }
  return [...workflows.values()];
}

const planState = {
  pending: "planned",
  planned: "planned",
  active: "active",
  completed: "completed",
  canceled: "canceled",
};

function parsePlan(kind, record) {
  const status = Object.hasOwn(planState, record.status) ? planState[record.status] : undefined;
  if (!status || !/^[A-Za-z0-9_-]{1,140}$/.test(record.id)) {
    throw new Error(`Unsupported HiFox ${kind}: ${record.id}.`);
  }
  const name =
    record.name?.trim() || (kind === "sprint" && record.number ? `Sprint ${record.number}` : "");
  const description = record.description ?? null;
  if (
    !name ||
    name.length > 120 ||
    name.includes("\u0000") ||
    (description && (description.length > 4_000 || description.includes("\u0000")))
  ) {
    throw new Error(`HiFox ${kind} exceeds the ticket plan field limits.`);
  }
  return {
    sourceKey: `hifox:${kind}:${record.id}`,
    kind,
    name,
    description,
    state: status,
    startsOn: record.startsAt ? record.startsAt.slice(0, 10) : null,
    endsOn: record.endsAt ? record.endsAt.slice(0, 10) : null,
  };
}

function readHiFox(...args) {
  return JSON.parse(
    execFileSync("hifox", [...args, "--output", "json"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 30_000,
    }),
  );
}

function exportAttachments(task) {
  const attachments = task.attachments ?? [];
  if (attachments.length > 12) throw new Error("A ticket has more than 12 source attachments.");
  if (!attachments.length) return [];
  const directory = mkdtempSync(path.join(tmpdir(), "rakazo-hifox-attachments-"));
  try {
    return attachments.map((file, index) => {
      if (
        !/^[A-Za-z0-9_-]{1,140}$/.test(file.id) ||
        typeof file.filename !== "string" ||
        file.filename.length > 200 ||
        Number(file.size) > 256 * 1024
      ) {
        throw new Error("A HiFox attachment exceeds Rakazo's import limits.");
      }
      const destination = path.join(directory, String(index));
      readHiFox("attachment", "download", file.id, "--output-dir", destination);
      const files = readdirSync(destination, { withFileTypes: true });
      if (files.length !== 1 || !files[0].isFile())
        throw new Error("HiFox did not download one file.");
      const bytes = readFileSync(path.join(destination, files[0].name));
      if (bytes.length > 256 * 1024) throw new Error("A HiFox attachment exceeds 256 KB.");
      return {
        sourceKey: `hifox:attachment:${file.id}`,
        name: file.filename,
        mimeType: file.mimeType || "application/octet-stream",
        contentBase64: bytes.toString("base64"),
      };
    });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

export function exportTicketLinks(tasks) {
  const included = new Set(tasks.map(({ id }) => id));
  const links = new Map();
  let omitted = 0;
  function add(from, to, kind) {
    if (!included.has(from) || !included.has(to) || from === to) {
      omitted += 1;
      return;
    }
    const [a, b] = kind === "related" && from > to ? [to, from] : [from, to];
    links.set(JSON.stringify([kind, a, b]), {
      kind,
      fromKey: `hifox:${a}`,
      toKey: `hifox:${b}`,
    });
  }
  for (const task of tasks) {
    if (task.parentTaskId) add(task.id, task.parentTaskId, "parent");
    for (const relation of task.relations ?? []) {
      const target = relation.relatedTask?.id;
      switch (relation.type) {
        case "blocks":
          add(task.id, target, "blocks");
          break;
        case "is_blocked_by":
          add(target, task.id, "blocks");
          break;
        case "relates_to":
          add(task.id, target, "related");
          break;
        default:
          omitted += 1;
      }
    }
  }
  return { links: [...links.values()], omitted };
}

function visibleConversationMessages(messages) {
  return messages
    .filter(
      (message) =>
        message.kind === "text" &&
        (message.role === "assistant" || message.role === "user") &&
        typeof message.content === "string",
    )
    .sort((first, second) => first.createdAt.localeCompare(second.createdAt))
    .map(({ role, createdAt, content, attachments }) => {
      const attachmentNames = (attachments ?? [])
        .map(({ filename }) => filename)
        .filter((name) => typeof name === "string" && name.length > 0);
      return {
        role,
        at: new Date(createdAt).toISOString(),
        text: content.replace(/\[([^\]]+)\]\(https?:\/\/[^)]+\)/g, "$1"),
        ...(attachmentNames.length ? { attachmentNames } : {}),
      };
    });
}

export function portableConversation(task, metadata, messages) {
  const visible = visibleConversationMessages(messages);
  if (!visible.length) return null;
  const title = metadata.title?.trim() || task.title;
  if (
    !/^[A-Za-z0-9_-]{1,140}$/.test(task.chatSessionId) ||
    (metadata.id && metadata.id !== task.chatSessionId) ||
    (metadata.taskId && metadata.taskId !== task.id) ||
    title.length > 200 ||
    title.includes("\u0000") ||
    visible.length > 100 ||
    JSON.stringify(visible).length > 262_144 ||
    visible.some(
      ({ text, attachmentNames }) =>
        text.includes("\u0000") ||
        (attachmentNames &&
          (attachmentNames.length > 20 ||
            attachmentNames.some((name) => name.length > 255 || name.includes("\u0000")))),
    )
  ) {
    throw new Error("The source conversation cannot be imported into this ticket.");
  }
  return { sourceKey: `hifox:conversation:${task.chatSessionId}`, title, messages: visible };
}

export function archiveConversation(task, messages) {
  const text = visibleConversationMessages(messages).map(
    ({ at, role, text }) => `[${at}] ${role === "user" ? "用户" : "Agent"}\n${text}`,
  );
  if (!text.length) return null;
  const content = Buffer.from(`HiFox ${task.identifier} 会话记录\n\n${text.join("\n\n")}\n`);
  if (content.length > 256 * 1024) throw new Error("The conversation archive exceeds 256 KB.");
  return {
    sourceKey: `hifox:conversation:${task.chatSessionId}`,
    name: `${task.identifier}-HiFox会话记录.txt`,
    mimeType: "text/plain",
    contentBase64: content.toString("base64"),
  };
}

function main([destination, ...args]) {
  const refs = [];
  const selected = [];
  let withAttachments = false;
  let withConversation = false;
  let withWorkflows = false;
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === "--attachments") {
      withAttachments = true;
    } else if (arg === "--task-types") {
      withWorkflows = true;
    } else if (arg === "--conversation") {
      withConversation = true;
    } else if (arg === "--project" || arg === "--sprint") {
      const id = args[++index];
      if (!id || !/^[A-Za-z0-9_-]{1,140}$/.test(id))
        throw new Error(`Expected a HiFox ID after ${arg}.`);
      selected.push({ kind: arg.slice(2), id });
    } else {
      if (!/^[A-Za-z][A-Za-z0-9]*-[A-Za-z0-9]+$/.test(arg)) {
        throw new Error("Expected a HiFox task reference.");
      }
      refs.push(arg);
    }
  }
  if (!destination || refs.length + selected.length === 0 || refs.length > 100) {
    throw new Error(
      "Usage: node scripts/hifox-ticket-export.mjs OUTPUT.json [TASK-REF...] [--project ID] [--sprint ID] [--attachments] [--conversation] [--task-types]",
    );
  }

  const tasks = refs.map((ref) => readHiFox("task", "view", ref));
  const spaces = new Set(tasks.map((task) => task.spaceId));
  if (spaces.size > 1) throw new Error("Export one HiFox space per file.");
  const planReferences = new Map(selected.map(({ kind, id }) => [`${kind}:${id}`, { kind, id }]));
  const tickets = tasks.map((task) => {
    const ticket = toImportTicket(task);
    if (withAttachments) ticket.attachments = exportAttachments(task);
    if (withConversation && task.chatSessionId) {
      const messages = readHiFox("chat", "messages", task.chatSessionId, "--limit", "100");
      const metadata = readHiFox("chat", "view", task.chatSessionId);
      const conversation = portableConversation(task, metadata, messages);
      if (conversation) {
        ticket.conversation = conversation;
        if ((ticket.attachments?.length ?? 0) < 12) {
          ticket.attachments = [...(ticket.attachments ?? []), archiveConversation(task, messages)];
        }
      }
    }
    for (const kind of ["project", "sprint"]) {
      const id = task[`${kind}Id`];
      if (!id) continue;
      planReferences.set(`${kind}:${id}`, { kind, id });
      ticket[`${kind}Key`] = `hifox:${kind}:${id}`;
    }
    return ticket;
  });
  if (new Set(tickets.map(({ sourceKey }) => sourceKey)).size !== tickets.length) {
    throw new Error("The references resolve to duplicate tasks.");
  }
  if (planReferences.size > 100) throw new Error("Split these plans into smaller files.");

  // The project detail endpoint can omit Space IDs that the list supplies.
  const listedProjects =
    spaces.size && [...planReferences.values()].some(({ kind }) => kind === "project")
      ? new Map(readHiFox("project", "list").map((project) => [project.id, project.spaceIds]))
      : new Map();
  const plans = [...planReferences.values()].map(({ kind, id }) => {
    const record =
      kind === "project" ? readHiFox(kind, "view", id, "--yes") : readHiFox(kind, "view", id);
    const planSpaces =
      kind === "project"
        ? record.spaceIds?.length
          ? record.spaceIds
          : (listedProjects.get(record.id) ?? [])
        : [record.spaceId];
    const [space] = spaces;
    if (space && !planSpaces.includes(space))
      throw new Error(`Selected ${kind} does not belong to the task space.`);
    return parsePlan(kind, record);
  });
  const { links, omitted } = exportTicketLinks(tasks);
  if (links.length > 250) throw new Error("Export the ticket links in smaller groups.");
  const workflows = withWorkflows ? exportWorkflows(tasks, tickets) : [];
  const payload = JSON.stringify(
    plans.length || links.length || workflows.length
      ? {
          version: 2,
          tickets,
          plans,
          ...(links.length ? { links } : {}),
          ...(workflows.length ? { workflows } : {}),
        }
      : { version: 1, tickets },
    null,
    2,
  );
  if (Buffer.byteLength(payload) > 2 * 1024 * 1024) {
    throw new Error("Split these tickets into smaller files.");
  }
  writeFileSync(destination, `${payload}\n`, { encoding: "utf8", mode: 0o600, flag: "wx" });
  console.log(
    `Exported ${tickets.length} ticket(s), ${plans.length} plan(s), and ${links.length} link(s).`,
  );
  if (omitted)
    console.warn(
      `Omitted ${omitted} link reference(s) of unsupported types or to tickets outside this export.`,
    );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
