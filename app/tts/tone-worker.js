'use strict';
const {workerData,parentPort}=require('node:worker_threads');
const {settle}=require('./intonation');
const {wav,parts,female}=workerData;
const result=settle(Buffer.from(wav),parts,female);
parentPort.postMessage(result.changes.length?result.wav:null);
