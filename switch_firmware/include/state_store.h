#pragma once

#include <Arduino.h>

struct PersistedConfig {
  bool autoRecovery;
  bool manualOffHold;
};

void stateStoreInit();
PersistedConfig stateStoreGet();
void stateStoreSetAutoRecovery(bool enabled);
void stateStoreSetManualOffHold(bool hold);

