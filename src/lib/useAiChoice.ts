import { invoke } from "@tauri-apps/api/core";
import { useCallback, useEffect, useState } from "react";

export type AiTool = { id: string; label: string; installed: boolean; models: { id: string; label: string; efforts: string[] }[] };

/** "ai_" is for book reports and scans, "ai_reader_" for sentences in the reader. */
type Scope = "ai_" | "ai_reader_";
let listing: Promise<AiTool[]> | null = null;
/** Asking the tools for their models starts them, so callers at the same moment share one answer. */
function listTools() {
  listing ??= invoke<AiTool[]>("list_ai_tools").finally(() => { listing = null; });
  return listing;
}
const setting = (key: string) => invoke<string | null>("get_app_setting", { key });
async function savedChoice(scope: Scope, tool: string): Promise<{ model: string; effort: string }> {
  // The reader has defaults of its own, which the backend knows.
  if (scope === "ai_reader_") return invoke("reader_ai_options", { tool });
  const [model, effort] = await Promise.all([setting(`${scope}model_${tool}`), setting(`${scope}effort_${tool}`)]);
  return { model: model || "", effort: effort || "" };
}

/** The saved AI tool, model and effort of one feature. */
export function useAiChoice(onError: (message: string) => void, scope: Scope = "ai_") {
  const modelKey = (tool: string) => `${scope}model_${tool}`;
  const effortKey = (tool: string) => `${scope}effort_${tool}`;
  const [tools, setTools] = useState<AiTool[]>([]);
  const [toolId, setToolId] = useState("claude");
  const [models, setModels] = useState<Record<string, string>>({});
  const [efforts, setEfforts] = useState<Record<string, string>>({});

  const refresh = useCallback(async () => {
    try {
      const found = await listTools();
      const [savedTool, saved] = await Promise.all([
        setting(`${scope}tool`),
        Promise.all(found.map((tool) => savedChoice(scope, tool.id))),
      ]);
      setTools(found);
      setModels(Object.fromEntries(found.map((tool, i) => [tool.id, saved[i].model])));
      setEfforts(Object.fromEntries(found.map((tool, i) => [tool.id, saved[i].effort])));
      const chosen = found.find((tool) => tool.id === savedTool) ?? found.find((tool) => tool.installed) ?? found[0];
      if (chosen) setToolId(chosen.id);
    } catch (reason) {
      onError(String(reason));
    }
  }, [onError, scope]);
  useEffect(() => {
    // Initial synchronization with the installed tools and saved choice.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void refresh();
  }, [refresh]);

  const tool = tools.find((item) => item.id === toolId);
  // A saved model can disappear from the account's list; fall back to Default.
  const model = tool?.models.some((item) => item.id === models[toolId]) ? models[toolId] : "";
  const levels = tool?.models.find((item) => item.id === model)?.efforts ?? [];
  // Models accept different levels; an unsupported saved level falls back to Default.
  const effort = levels.includes(efforts[toolId]) ? efforts[toolId] : "";
  const save = (key: string, value: string) =>
    void invoke("set_app_setting", { key, value }).catch((reason) => onError(String(reason)));
  return {
    tools, tool, toolId, model, effort, levels, refresh,
    chooseTool: (value: string) => { setToolId(value); save(`${scope}tool`, value); },
    chooseModel: (value: string) => {
      setModels({ ...models, [toolId]: value });
      save(modelKey(toolId), value);
      // The reader's backend uses the saved effort as it is, so it must fit the model.
      const accepted = tool?.models.find((item) => item.id === value)?.efforts ?? [];
      if (scope === "ai_reader_" && !accepted.includes(efforts[toolId])) {
        setEfforts({ ...efforts, [toolId]: "" });
        save(effortKey(toolId), "");
      }
    },
    chooseEffort: (value: string) => { setEfforts({ ...efforts, [toolId]: value }); save(effortKey(toolId), value); },
  };
}
