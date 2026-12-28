#include "loop-guard.h"
#include <cassert>
#include <vector>
int main(){
  for(int period=1;period<=16;period++){
    std::vector<int32_t> h;
    bool rejected=false;
    for(int i=0;i<100;i++){
      float scores[32]={};
      const bool ok=tc_guard(scores,32,31,h.data(),i);
      assert(scores[31]==0);
      if(!ok){rejected=true;break;}
      if(i<20||i<4*period)assert(scores[i%period]==0);
      else assert(scores[i%period]==-4);
      h.push_back(i%period);
    }
    assert(rejected);
  }
  std::vector<int32_t> h;
  for(int i=0;i<2048;i++){
    float scores[32]={};
    assert(tc_guard(scores,32,31,h.data(),i));
    for(float x:scores)assert(x==0);
    h.push_back((i/3)%29);
  }
}
