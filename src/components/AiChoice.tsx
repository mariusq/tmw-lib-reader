import type { useAiChoice } from "../lib/useAiChoice";

const effortNames: Record<string, [string, string]> = {
  low: ["低", "Low"],
  medium: ["中", "Medium"],
  high: ["高", "High"],
  xhigh: ["非常に高い", "Extra high"],
  max: ["最大", "Max"],
  ultra: ["ウルトラ", "Ultra"],
};

export function AiChoicePicker({ choice, language, disabled, onChange }: {
  choice: ReturnType<typeof useAiChoice>;
  language: "ja" | "en";
  disabled: boolean;
  onChange?: () => void;
}) {
  const t = (ja: string, en: string) => (language === "ja" ? ja : en);
  const pick = (choose: (value: string) => void) => (event: { target: { value: string } }) => {
    choose(event.target.value);
    onChange?.();
  };
  return (
    <div className="grid gap-4 sm:grid-cols-3">
      <label>
        {t("ツール", "Tool")}
        <select className="control mt-1" value={choice.toolId} disabled={disabled || !choice.tools.length} onChange={pick(choice.chooseTool)}>
          {choice.tools.map((item) => (
            <option key={item.id} value={item.id}>
              {item.label}
              {item.installed ? "" : t("（未インストール）", " (not installed)")}
            </option>
          ))}
        </select>
      </label>
      <label>
        {t("モデル", "Model")}
        <select className="control mt-1" value={choice.model} disabled={disabled || !choice.tool} onChange={pick(choice.chooseModel)}>
          {choice.tool?.models.map((item) => (
            <option key={item.id} value={item.id}>
              {item.id ? item.label : t("既定", "Default")}
            </option>
          ))}
        </select>
      </label>
      <label>
        {t("思考の深さ", "Effort")}
        <select className="control mt-1" value={choice.effort} disabled={disabled || !choice.levels.length} onChange={pick(choice.chooseEffort)}>
          <option value="">{t("既定", "Default")}</option>
          {choice.levels.map((level) => (
            <option key={level} value={level}>
              {effortNames[level] ? t(...effortNames[level]) : level}
            </option>
          ))}
        </select>
      </label>
    </div>
  );
}
