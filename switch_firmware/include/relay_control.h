#pragma once

#include <Arduino.h>

void relayInit();
void relayStartPulse(uint32_t durationMs);
void relayUpdate();
bool relayIsActive();
void relayForceOff();

