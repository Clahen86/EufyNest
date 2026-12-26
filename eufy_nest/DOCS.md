# EufyNest

Eufy cameras, doorbells and HomeBase in Home Assistant. Not made by or affiliated with Eufy or Anker.

## Configuration

- **Eufy e-mail / password**: best a separate Eufy account that your HomeBase is shared with (in the Eufy app: *Settings →
  Device sharing*). Your own login here would log out the Eufy app on your phone.
- **Country**: the account's country, two letters (DK, DE, GB …).
- **Check the connection every**: how often the HomeBase is asked a small question (default 10 minutes). It never wakes a
  camera.
- **Live video at most**: live video always stops after this many seconds (default 60).
- **HomeBase address**: only if the HomeBase isn't found by itself.

After the first start, Home Assistant shows *EufyNest found* under *Devices & services*. A code from Eufy (e-mail) or a
picture code is typed in there, not here.

## What it stores

Only the last picture of each camera, in the add-on's own folder. No clips, no history.
