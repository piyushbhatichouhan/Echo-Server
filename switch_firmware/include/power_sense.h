#pragma once

#include <Arduino.h>

enum class PowerState : uint8_t {
  UNKNOWN = 0,
  OFF,
  ON
};

struct PowerReading {
  uint16_t rawAdc;
  float pinVoltage;
  float sourceVoltage;
  PowerState state;
};

void powerSenseInit();
void powerSenseUpdate();
PowerReading powerSenseCurrent();
const char* powerStateToString(PowerState state);
