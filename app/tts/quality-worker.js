'use strict';
const {workerData,parentPort}=require('node:worker_threads');
const {profile,inspect}=require('./voice-quality');
const {wav,reference,cached,questionLead,checkLoop}=workerData;
const ref=reference?profile(Buffer.from(reference)):cached;
parentPort.postMessage({ref,result:inspect(Buffer.from(wav),ref,{questionLead,checkLoop})});
