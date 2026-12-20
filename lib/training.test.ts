import assert from "node:assert/strict";
import test from "node:test";
import { canScheduleTrainingReminder, enrollmentState, mergeTrainingData, openingCountdown, removeRedundantCourseFallbacks, summaryText, trainingCourseFinished, trainingReminderKey, trainingStatus } from "./training.ts";

const now = new Date("2026-09-26T12:00:00-03:00");
const course = { capacitacion_id: 10, nombre: "Curso oficial", token: "abc", slug: "curso-oficial", niveles: "Secundario" };
const commission = { id: 20, capacitacion_id: 10, fecha_apertura_preinscripcion: "2026-09-25 08:00:00", fecha_cierre_preinscripcion: "2026-09-28 08:00:00", fecha_inicio: "2026-10-01", fecha_fin: "2026-10-10", comision_cerrada: 0 };

test("incluye una comisión abierta aunque su capacitación no esté en el catálogo", () => {
  const result = mergeTrainingData([], [{ ...commission, nombre: "Curso huérfano", token: "x", slug: "huerfano" }], now);
  assert.equal(result.length, 1);
  assert.equal(result[0].status, "inscripción abierta");
  assert.equal(result[0].metadata.trainingId, "10");
  assert.equal(result[0].metadata.commissionId, "20");
});

test("calcula estados reales y respeta las fechas límite", () => {
  assert.equal(trainingStatus(commission, now), "inscripción abierta");
  assert.equal(trainingStatus(commission, new Date("2026-09-24T12:00:00-03:00")), "próximamente");
  assert.equal(trainingStatus(commission, new Date("2026-09-28T08:00:00-03:00")), "inscripción abierta");
  assert.equal(trainingStatus(commission, new Date("2026-09-29T12:00:00-03:00")), "inscripción cerrada");
  assert.equal(trainingStatus(commission, new Date("2026-10-05T12:00:00-03:00")), "inscripción cerrada");
  assert.equal(trainingStatus(commission, new Date("2026-10-11T12:00:00-03:00")), "finalizada");
});

test("representa varias comisiones de una capacitación por separado", () => {
  const result = mergeTrainingData([course], [commission, { ...commission, id: 21 }], now);
  assert.deepEqual(result.map((item) => item.id), ["fdci:commission:20", "fdci:commission:21"]);
});

test("una comisión repetida por la API conserva un único identificador estable", () => {
  const result = mergeTrainingData([course, course], [commission, commission], now);
  assert.deepEqual(result.map((item) => item.id), ["fdci:commission:20"]);
});

test("mantiene una capacitación sin comisión como consultable", () => {
  const [result] = mergeTrainingData([course], [], now);
  assert.equal(result.status, "consultar");
  assert.equal(result.metadata.entity, "course");
  assert.equal(result.metadata.registrationOpensAt, undefined);
  assert.equal(result.metadata.registrationClosesAt, undefined);
  assert.equal(result.metadata.dateStatus, "unknown");
});

test("FDCI no infiere inscripción cerrada a partir de un inicio futuro sin fechas de inscripción", () => {
  const [result] = mergeTrainingData([course], [{ ...commission, fecha_apertura_preinscripcion: undefined, fecha_cierre_preinscripcion: undefined, fecha_inicio: "2026-10-01", fecha_fin: "2026-10-10", comision_cerrada: 0 }], now);
  assert.equal(result.status, "consultar");
  assert.equal(result.metadata.dateStatus, "course_confirmed", "la fuente confirma el cursado, no la inscripción");
  assert.equal(result.metadata.registrationOpensAt, undefined);
  assert.equal(result.metadata.preinscripcionFechaConfirmada, false);
});

test("FDCI descarta fechas inválidas en vez de declararlas confirmadas", () => {
  const [result] = mergeTrainingData([course], [{ ...commission, fecha_apertura_preinscripcion: "próximamente", fecha_cierre_preinscripcion: undefined, fecha_inicio: undefined, fecha_fin: undefined }], now);
  assert.equal(result.metadata.registrationOpensAt, undefined);
  assert.equal(result.metadata.dateStatus, "unknown");
  assert.equal(result.status, "consultar");
});

test("FDCI no anuncia la fecha resumida sin una comisión verificable", () => {
  const [result] = mergeTrainingData([{ ...course, proxima_fecha_preinscripcion: "2026-10-04 23:00:00" }], [], now);
  assert.equal(result.status, "consultar");
  assert.equal(result.metadata.registrationOpensAt, undefined);
  assert.equal(result.metadata.preinscripcionFechaConfirmada, false);
  const [withoutOpening] = mergeTrainingData([{ ...course, proxima_fecha_preinscripcion: "2026-10-04 23:00:00" }], [{ ...commission, fecha_apertura_preinscripcion: undefined }], now);
  assert.equal(withoutOpening.metadata.registrationOpensAt, undefined, "ni el catálogo ni el inicio de cursado reemplazan la apertura ausente de la comisión");
});

test("FDCI prefiere las fechas y horas de la comisión al catálogo y al cursado", () => {
  const [result] = mergeTrainingData([{ ...course, proxima_fecha_preinscripcion: "2026-10-04 23:00:00" }], [{ ...commission, id: 6294, fecha_apertura_preinscripcion: "2026-09-11 23:00:00", fecha_cierre_preinscripcion: "2026-09-14 08:00:00", fecha_inicio: "2026-09-16", fecha_fin: "2026-10-02" }], new Date("2026-09-30T12:00:00-03:00"));
  assert.equal(result.id, "fdci:commission:6294");
  assert.equal(result.metadata.registrationOpensAt, "2026-09-11T23:00:00-03:00");
  assert.equal(result.metadata.registrationClosesAt, "2026-09-14T08:00:00-03:00");
  assert.equal(result.metadata.courseStartsAt, "2026-09-16T00:00:00-03:00");
  assert.equal(result.metadata.preinscripcionFechaConfirmada, true);
  assert.equal(result.status, "inscripción cerrada");
  assert.equal(trainingReminderKey(result.metadata), "fdci:commission:6294");
});

test("FDCI respeta un cierre oficial aunque la ventana todavía no terminó", () => {
  assert.equal(trainingStatus({ ...commission, isActivePre: 0 }, now), "inscripción cerrada");
  assert.equal(trainingStatus({ ...commission, isActivePre: 0 }, new Date("2026-09-24T12:00:00-03:00")), "inscripción cerrada");
  assert.equal(trainingStatus({ ...commission, comision_cerrada: 1 }, new Date("2026-09-24T12:00:00-03:00")), "inscripción cerrada");
  assert.equal(trainingStatus({ ...commission, fecha_cierre_preinscripcion: undefined }, now), "consultar", "sin cierre ni estado abierto oficial no se presume abierta indefinidamente");
});

test("cupo, apertura ausente y recordatorios no crean oportunidades falsas", () => {
  const future = { entity: "commission" as const, trainingId: "20", registrationOpensAt: "2026-09-27T23:00:00-03:00",
    registrationClosesAt: "2026-09-29T08:00:00-03:00", registrationHasTime: true, dateStatus: "confirmed" as const };
  assert.equal(enrollmentState({ ...future, availablePreCapacity: 0 }, "próximamente", "UPCOMING", now), "SIN_CUPO");
  assert.equal(enrollmentState({ ...future, registrationOpensAt: undefined }, "inscripción abierta", "ACTIVE", now), "SIN_FECHA_CONFIRMADA");
  assert.equal(enrollmentState({ ...future, registrationOpensAt: undefined, dateStatus: "tentative" }, "inscripción abierta", "ACTIVE", now), "SIN_FECHA_CONFIRMADA");
  assert.equal(canScheduleTrainingReminder(future, "próximamente", "UPCOMING", now), true);
  assert.equal(canScheduleTrainingReminder({ ...future, dateStatus: "tentative" }, "próximamente", "UPCOMING", now), false);
  assert.equal(canScheduleTrainingReminder({ ...future, registrationHasTime: false }, "próximamente", "UPCOMING", now), false);
  assert.equal(canScheduleTrainingReminder({ ...future, availablePreCapacity: 0 }, "próximamente", "UPCOMING", now), false);
  assert.equal(canScheduleTrainingReminder(future, "inscripción abierta", "ACTIVE", new Date("2026-09-27T23:00:00-03:00")), false);
  assert.equal(canScheduleTrainingReminder(future, "inscripción cerrada", "CLOSED", now), false);
});

test("FDCI conserva cupo cero sin anunciar inscripción disponible", () => {
  const observedAt = new Date("2026-10-20T13:00:00-03:00");
  const [item] = mergeTrainingData([course], [{ ...commission, id: 6397, fecha_apertura_preinscripcion: "2026-10-19 22:00:00", fecha_cierre_preinscripcion: "2026-10-21 08:00:00", fecha_inicio: "2026-10-22", fecha_fin: "2026-10-31", cupo: 300, cupo_preinscripcion: 450, cupo_disponible_pre: 0 }], observedAt);
  assert.equal(item.metadata.capacity, 300);
  assert.equal(item.metadata.preCapacity, 450);
  assert.equal(item.metadata.availablePreCapacity, 0);
  assert.equal(item.metadata.registrationOpensAt, "2026-10-19T22:00:00-03:00");
  assert.equal(item.metadata.registrationClosesAt, "2026-10-21T08:00:00-03:00");
  assert.equal(enrollmentState(item.metadata, item.status, "ACTIVE", observedAt), "SIN_CUPO");
});

test("FDCI comisión 5446 mantiene separados inscripción cerrada y curso finalizado", () => {
  const observedAt = new Date("2026-12-02T12:00:00-03:00");
  const officialCommission = { id: 5446, capacitacion_id: 2699, fecha_apertura_preinscripcion: "2026-04-10 22:00:00",
    fecha_cierre_preinscripcion: "2026-04-13 22:00:00", fecha_inicio: "2026-04-16", fecha_fin: "2026-05-28",
    comision_cerrada: 0, isActivePre: 0, cupo: 70, cupo_preinscripcion: 140, cupo_disponible_pre: 0 };
  const [item] = mergeTrainingData([{ ...course, capacitacion_id: 2699 }], [officialCommission], observedAt);
  assert.equal(item.id, "fdci:commission:5446");
  assert.equal(item.metadata.registrationOpensAt, "2026-04-10T22:00:00-03:00");
  assert.equal(item.metadata.registrationClosesAt, "2026-04-13T22:00:00-03:00");
  assert.equal(item.metadata.courseStartsAt, "2026-04-16T00:00:00-03:00");
  assert.equal(item.metadata.courseEndsAt, "2026-05-28T23:59:59-03:00");
  assert.equal(item.metadata.capacity, 70);
  assert.equal(item.metadata.preCapacity, 140);
  assert.equal(item.status, "finalizada");
  assert.equal(trainingCourseFinished(item.metadata, observedAt), true);
  assert.equal(enrollmentState(item.metadata, item.status, "EXPIRED", observedAt), "CERRADA");
  assert.equal(canScheduleTrainingReminder(item.metadata, item.status, "EXPIRED", observedAt), false);
});

test("no marca un curso como finalizado por fechas tentativas ni antes del fin oficial", () => {
  const metadata = { entity: "course" as const, trainingId: "tentative", dateStatus: "tentative" as const, courseEndsAt: "2026-05-28T23:59:59-03:00" };
  assert.equal(trainingCourseFinished(metadata, new Date("2026-12-02T12:00:00-03:00")), false);
  assert.equal(trainingCourseFinished({ ...metadata, dateStatus: "course_confirmed" }, new Date("2026-05-28T23:59:58-03:00")), false);
});

test("al importar una comisión, omite la representación genérica del mismo curso sin perder comisiones distintas", () => {
  const rows = [
    { id: "fdci:course:2699", source: "Capacitación Docente", kind: "capacitacion", metadata: JSON.stringify({ entity: "course", trainingId: "2699" }) },
    { id: "fdci:commission:5446", source: "Capacitación Docente", kind: "capacitacion", metadata: JSON.stringify({ entity: "commission", trainingId: "2699", commissionId: "5446" }) },
    { id: "fdci:commission:5447", source: "Capacitación Docente", kind: "capacitacion", metadata: JSON.stringify({ entity: "commission", trainingId: "2699", commissionId: "5447" }) },
    { id: "infd:2699", source: "INFoD / AulaS-TIC", kind: "capacitacion", metadata: JSON.stringify({ entity: "course", trainingId: "2699" }) },
  ];
  assert.deepEqual(removeRedundantCourseFallbacks(rows).map((row) => row.id), ["fdci:commission:5446", "fdci:commission:5447", "infd:2699"]);
});

test("calcula la cuenta regresiva sin inventar hora", () => {
  assert.equal(openingCountdown("2026-09-26T14:35:00-03:00", new Date("2026-09-26T12:00:00-03:00")), "Abre en 2 h 35 min");
  assert.equal(openingCountdown("2026-09-27T00:00:00-03:00", now, false), "Abre mañana");
  assert.equal(openingCountdown("2026-09-27T23:00:00-03:00", now), "Abre mañana");
});

test("admite respuestas oficiales vacías", () => assert.deepEqual(mergeTrainingData([], [], now), []));

test("el resumen visible descarta restos de HTML, CSS y JavaScript sin perder contenido ni enlaces", () => {
  const summary = '<style>.wp-block-x{color:#333;margin:0}</style><p>Curso de <strong>lectura</strong> &amp; escritura en Tucum&aacute;n</p>'
    + '<script type="application/ld+json">{"@context":"https://schema.org","@type":"Course"}</script>'
    + '<p>M&aacute;s info: <a href="https://red.infd.edu.ar/curso/">https://red.infd.edu.ar/curso/</a></p>'
    + 'function init(){window.tracked=1}';
  assert.equal(summaryText(summary), "Curso de lectura & escritura en Tucumán\nMás info: https://red.infd.edu.ar/curso/");
  assert.equal(summaryText("Texto&nbsp;escapado &lt;p&gt;visible&lt;/p&gt;"), "Texto escapado visible");
  assert.equal(summaryText(""), "");
  assert.equal(summaryText(null), "");
  assert.equal(summaryText(".wp-block-x{color:#333} Contenido real"), "Contenido real");
  const plain = "Curso autoasistido de 4 semanas.\nInscripción: 14/09 al 26/09.";
  assert.equal(summaryText(plain), plain);
  assert.equal(summaryText("Ver https://aulastic.infd.edu.ar/catalogo.cgi?wAccion=oferta_view&oferta_id=751"), "Ver https://aulastic.infd.edu.ar/catalogo.cgi?wAccion=oferta_view&oferta_id=751");
});

test("propaga una caída temporal para conservar los datos almacenados", async () => {
  const load = async (fetcher: () => Promise<Parameters<typeof mergeTrainingData>[0]>) => mergeTrainingData(await fetcher(), [], now);
  await assert.rejects(load(async () => { throw new Error("API temporalmente caída"); }), /temporalmente caída/);
});

test("una inscripción vencida no permanece abierta por una etiqueta antigua de FDCI", () => {
  const metadata = { entity: "commission" as const, trainingId: "10", registrationOpensAt: "2026-09-25T08:00:00-03:00", registrationClosesAt: "2026-09-28T08:00:00-03:00", dateStatus: "confirmed" as const };
  assert.equal(enrollmentState(metadata, "inscripción abierta", "ACTIVE", new Date("2026-09-29T12:00:00-03:00")), "CERRADA");
  assert.equal(enrollmentState(metadata, "inscripción abierta", "CLOSED", now), "CERRADA");
});

test("apertura futura, hoy y abierta se distinguen por la hora de inscripción", () => {
  const metadata = { entity: "course" as const, trainingId: "10", registrationOpensAt: "2026-09-27T23:00:00-03:00", registrationClosesAt: "2026-09-29T08:00:00-03:00", dateStatus: "confirmed" as const };
  assert.equal(enrollmentState(metadata, "próximamente", "UPCOMING", now), "PROXIMAMENTE");
  assert.equal(enrollmentState(metadata, "próximamente", "UPCOMING", new Date("2026-09-27T12:00:00-03:00")), "ABRE_HOY");
  assert.equal(enrollmentState(metadata, "inscripción abierta", "ACTIVE", new Date("2026-09-27T23:01:00-03:00")), "ABIERTA");
  assert.equal(enrollmentState(metadata, "inscripción abierta", "ACTIVE", new Date("2026-09-29T08:01:00-03:00")), "CERRADA");
});

test("una fecha de apertura sin hora no se anuncia abierta a medianoche", () => {
  const metadata = { entity: "course" as const, trainingId: "11", registrationOpensAt: "2026-09-27T00:00:00-03:00", registrationHasTime: false, registrationClosesAt: "2026-09-30T23:59:59-03:00", dateStatus: "confirmed" as const };
  assert.equal(enrollmentState(metadata, "consultar", "UPCOMING", new Date("2026-09-27T12:00:00-03:00")), "ABRE_HOY");
});

test("inicio de cursado y ventana general no se convierten en apertura de curso", () => {
  assert.equal(enrollmentState({ entity: "course", trainingId: "10", courseStartsAt: "2026-10-01T00:00:00-03:00", dateStatus: "course_confirmed" }, "consultar", "UNKNOWN", now), "SIN_FECHA_CONFIRMADA");
  assert.equal(enrollmentState({ entity: "course", trainingId: "11", generalWindowOpensAt: "2026-10-01T00:00:00-03:00", dateStatus: "general_window" }, "consultar", "UNKNOWN", now), "SIN_FECHA_CONFIRMADA");
});

test("cohorte tentativa CeNET se anuncia antes, pero no se declara abierta sin confirmación", () => {
  const metadata = { entity: "course" as const, trainingId: "cenet:2026:6", registrationOpensAt: "2026-10-05T00:00:00-03:00", registrationClosesAt: "2026-10-12T23:59:59-03:00", dateStatus: "tentative" as const };
  assert.equal(enrollmentState(metadata, "próximamente", "UNKNOWN", now), "PROXIMAMENTE");
  assert.equal(enrollmentState(metadata, "próximamente", "UNKNOWN", new Date("2026-10-06T12:00:00-03:00")), "SIN_FECHA_CONFIRMADA");
  assert.equal(enrollmentState(metadata, "próximamente", "UNKNOWN", new Date("2026-10-13T12:00:00-03:00")), "CERRADA");
  assert.equal(enrollmentState(metadata, "inscripción abierta", "ACTIVE", new Date("2026-10-11T12:00:00-03:00")), "ABIERTA", "el aviso explícito de la cohorte confirma el estado, no las fechas tentativas");
});
