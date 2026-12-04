import { reconcileNewsTurso } from "./news-reconciliation.mjs";

try{await reconcileNewsTurso({emit:value=>console.log(value)});}
catch(error){
  const code=/^[A-Z0-9_:-]{1,100}$/.test(error?.message||"")?error.message:"NEWS_RECONCILE_FAILED";
  console.error(code);
  process.exitCode=1;
}
