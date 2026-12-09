export type GraphicsProfile = "normal" | "economy";

const storageKey = "tecmon.graphics-profile.v1";

export function readGraphicsProfile(): GraphicsProfile {
  try {
    return localStorage.getItem(storageKey) === "economy"
      ? "economy"
      : "normal";
  } catch {
    return "normal";
  }
}

export function saveGraphicsProfile(profile: GraphicsProfile) {
  try {
    localStorage.setItem(storageKey, profile);
  } catch {
    // Storage may be disabled. The current tab still retains the preference.
  }
}

export function GraphicsProfileSetting({
  profile,
  change,
}: {
  profile: GraphicsProfile;
  change: (profile: GraphicsProfile) => void;
}) {
  return (
    <>
      <label className="control">
        Perfil gráfico
        <select
          value={profile}
          onChange={(event) =>
            change(
              event.currentTarget.value === "economy" ? "economy" : "normal",
            )
          }
        >
          <option value="normal">Normal</option>
          <option value="economy">Econômico</option>
        </select>
      </label>
      <p>
        {profile === "normal"
          ? "Qualidade visual e efeitos completos disponíveis."
          : "Reduz efeitos gráficos para diminuir o uso de recursos."}
      </p>
    </>
  );
}
