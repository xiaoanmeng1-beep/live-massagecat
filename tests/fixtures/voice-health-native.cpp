// Native diagnostic protocol smoke test; no model, audio or production data.
#include "qwen.h"
#include "yyjson.h"
#include <atomic>
#include <thread>
#include <iostream>
#include <cstring>
#include <cstdlib>
#include "health.h"
int main(){
 {HealthScope h("one");health_generation(true);
  health_log(QT_LOG_INFO,"[VoiceHealth] op prefill",nullptr);
  std::this_thread::sleep_for(std::chrono::milliseconds(10));health_emit("sample");
  health_log(QT_LOG_INFO,"[VoiceHealth] op predictor",nullptr);
  health_log(QT_LOG_INFO,"[VoiceHealth] frame 7",nullptr);health_emit("sample");
  health_log(QT_LOG_INFO,"[Pipeline] Generation done : 7 frames",nullptr);
  health_log(QT_LOG_INFO,"[VoiceHealth] decode-compute",nullptr);
 }
 {HealthScope h("two");health_generation(true);health_emit("sample");}
}
