import { installOracleSettings, oracleSettings, readRunConfig } from "starship-engine:settings";

export const readSeedAgain = (): void => {
  const settings = oracleSettings();
  installOracleSettings(settings, readRunConfig(process.env, settings));
};
