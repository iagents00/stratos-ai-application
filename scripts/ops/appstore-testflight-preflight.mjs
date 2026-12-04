import { pathToFileURL } from "node:url";
import { APP_ID, appleRequest } from "./appstore-release.mjs";

const BUNDLE_ID = "com.stratoscapitalgroup.crm";

export async function checkTestFlight(request) {
  const { data: app } = await request("GET", `/v1/apps/${APP_ID}?fields[apps]=bundleId`);
  if (app?.id !== APP_ID || app.attributes?.bundleId !== BUNDLE_ID) {
    throw new Error("App Store Connect no devolvió el identificador de Stratos esperado.");
  }
  // Reading the app itself can succeed while agreements block platform operations.
  await request("GET", `/v1/apps/${APP_ID}/appStoreVersions?filter[platform]=IOS&limit=1`);
  return { appId: APP_ID, bundleId: BUNDLE_ID };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  Promise.resolve().then(() => checkTestFlight(appleRequest())).then(({ bundleId }) => {
    console.log(`App Store Connect confirmó el acceso a iOS para ${bundleId}.`);
  }).catch(error => {
    if (error.message.includes("REQUIRED_AGREEMENTS_MISSING_OR_EXPIRED")) {
      console.error("App Store Connect requiere un acuerdo vigente. El titular debe revisar el aviso de Apple antes de volver a ejecutar TestFlight.");
    }
    console.error(error.message);
    process.exitCode = 1;
  });
}
