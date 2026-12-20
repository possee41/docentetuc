export const SIME_VACANCY_INSCRIPTION_URL = "https://sime.educaciontuc.gov.ar:8089/Vacantes/Inscripcion#no-back-button";

const REGISTRATION_ACTION_LABELS = new Set(["Consultar vacante en SIME", "Inscribirme en SIME"]);

export function isSimeRegistrationAction(label: string) {
  return REGISTRATION_ACTION_LABELS.has(label);
}

export function simeVacancyActionUrl(label: string, officialDetailUrl: string) {
  return isSimeRegistrationAction(label) ? SIME_VACANCY_INSCRIPTION_URL : officialDetailUrl;
}
