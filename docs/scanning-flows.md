# Scanning flows

This document is the source of truth for dock scanning and for the status changes that follow each dock action. Collections, field names, and status enums are defined in [`domain-model.md`](./domain-model.md). How a booking creates items, child shipments, and routes is defined in [`business-workflows.md`](./business-workflows.md). This flow is implemented in the backend `dock-tasks` module (the dock endpoints, and the rule that decides when an action is complete), in one consumer of `dock.item.handled` that lets each module write the data it owns (§3, §8), and in the `messaging` module (RabbitMQ). The dock desk, where a person works one cross-dock, is specified in §12. A booking has no barcode. The first inbound assigns one, once, and prints a label that is not stored. A later dock scans that same label. To move one item into or out of a dock, **two tasks** are created together: a scan task and a `PHOTO` task. They may be completed in either order. The item, the next tasks, and every status change follow only when both are `COMPLETED`. Scanning stays off the route page.

Read this file before adding a scan API, a dock screen, a DockTask write, or a RabbitMQ client. Do not invent a second status machine. If a change here conflicts with `domain-model.md`, stop and ask; do not edit the domain model silently.

## 1. What a scan is

A scan records one physical fact about one item at one location: the item arrived, the item left, or the item is missing. The HTTP request stores the task that was done. When an action is complete, the request creates the next tasks and publishes one message; a consumer then lets each module update the data it owns: the item, then the route, then the shipments.

Two kinds of route already exist:

| Route | Ends | How many shipments |
| --- | --- | --- |
| Store–dock | A store and one cross-dock | One child shipment |
| Dock–dock | Two cross-docks, one direction, one Vietnam day, one `MORNING` or `EVENING` slot | Many child shipments |

A child shipment is a leg. The root shipment is the booking. The root is never placed on a route. A path through two provinces is three legs:

1. **A → A'.** Store to the pickup dock. Its own route.
2. **A' → B'.** Dock to dock. The shared route.
3. **B' → B.** Dock to the drop-off store. Its own route.

The same province has two legs, A → A' and A' → B, and no dock–dock route. Every rule below still applies: there is simply no middle route.

No DockTask is created by booking or by route assignment. The first tasks appear when confirm pickup (§4.1) has run, and that request creates them (§5).

## 2. Words

| Word | Means |
| --- | --- |
| Leg | A child shipment. `parentId` points at the root. |
| Stop | One embedded stop on a route. A route in this flow has two stops. There is no RouteStop collection. |
| Expected item | An item whose child shipment is in the route's `shipmentIds`, and whose status is not `EXCEPTION`. |
| Pair | The scan task and the `PHOTO` task of one item at one stop. Their key is the same `itemId`, `routeId`, and `locationId`. There is one pair per key. |
| Handled | The item's action at this stop is committed: both tasks of its pair are `COMPLETED` (or the missing task is); a pickup or a delivery has no task and is handled when the request is accepted. The Routes consumer records it on the route row (§4.7). |
| Last known location | `Item.currentLocationId`. It changes when a committed scan or a manual delivery confirms the item is there. While the item is `IN_TRANSIT` it still shows the place it left. |

Status values already in the schemas:

| Entity | Values this flow uses |
| --- | --- |
| Item | `CREATED`, `IN_TRANSIT`, `AT_DOCK`, `DELIVERED`, `EXCEPTION` |
| Shipment (root and leg) | `CREATED`, `IN_TRANSIT`, `AT_DOCK`, `DELIVERED`, `EXCEPTION` |
| Route | `PLANNED`, `IN_PROGRESS`, `COMPLETED` |
| Route stop and delivery point | `PENDING`, `PROCESSING`, `COMPLETED` |
| DockTask | `PENDING`, `COMPLETED` |

`CANCELLED`, `FAILED`, `SKIPPED`, `ARRIVED`, `IN_PROGRESS` (of a task), and `INSPECTION` are not used here. A scan task does not store a photo; the photo is its own `PHOTO` task (§4.6).

`Item.shipmentId` is the booking (root shipment) the item belongs to. It is set at booking and never changes. `currentLegId` is the leg that carries the item. It is set only while the item is `IN_TRANSIT`, and absent while it waits (`CREATED`), is at a dock (`AT_DOCK`), is `DELIVERED`, or is `EXCEPTION`. The Items of a booking are found by `Item.shipmentId`; a shipment has no list of its Items.

The route's `items` are rows `{ itemId, shipmentId (the leg), marks }`. A row holds no item data: the code, description, unit, weight and barcode are read from the Item whenever a route is shown. `RoutesService` is the only writer of a row, and only the marks `leftAt`, `arrivedAt` and `missingLocationId`, when the consumer runs (§4.7). A request never writes it. `driverName` and `vehiclePlate` stay the fixed placeholders.

`performedBy` on every task a dock action completes is the id of the logged-in caller, taken from the token ([`domain-model.md` §4.2](./domain-model.md#42-user)). A `PENDING` task has no `performedBy` until someone completes it. Booking still writes the placeholder ULID `01ARZ3NDEKTSV4RRFFQ69G5FAV` on a route's `createdBy`; the dock actions do not change it.

## 3. What the request writes, and what the consumer writes

MongoDB in this project is a standalone server. A request cannot commit the task, the item, the route, and both shipments in one transaction. The work is therefore split in two, and a short delay between them is accepted (§8).

**The request writes the tasks, then publishes once.**

1. Complete the task the caller worked on (a scan task or a `PHOTO` task), or create the `COMPLETED` missing task (§4.4). Pickup and delivery (§4.1, §4.5) are not scans and write no task.
2. Decide whether the action is complete:
   - A scan or a photo: load the other task of the pair (same `itemId`, `routeId`, and `locationId`). The action is complete when both are `COMPLETED` and neither was closed by "mark missing" (`metadata.reason` is not `MISSING`). While one of them is `PENDING` the request ends here: nothing is created and nothing is published.
   - Missing, pickup, and delivery are complete at once.
3. When the action is complete, create the next pair of tasks when §5 says so, then publish one `dock.item.handled` message (§8). The message carries `action`, `taskId` (none for a pickup or a delivery), and the item, route, location, and leg ids.
4. Return success. A scan or photo answer lists the pair it created in `pendingTasks`. The item, the route, and the shipments are updated by the consumer a moment later.

The same function does steps 3 for every action. A failed publish answers `503` after the task is saved; the caller repeats the request, which completes nothing again (§4.2, §4.6), creates no second pair, and publishes again. If the API process stops after the task was saved and before the publish, the operator repeats the scan or the photo; nothing is replayed at startup.

**One consumer writes the rest.** `ItemHandledConsumer` (in the `dock-tasks` module) reads `crossdock.item-handled` and calls three services in this order. Each service writes only its own collection:

| Step | Service | Writes |
| --- | --- | --- |
| 1 | `ItemsService.applyHandled` | The item's `status`, `currentLocationId`, `currentLegId` (§4.7). |
| 2 | `RoutesService.applyHandled` | The row marks, the two stops, the route status and `actualWindow`. |
| 3 | `ShipmentStatusService.apply` | The status of every leg of the route and its two `deliveryInfos`, then each root's status and its delivery point for this hop (§6). |

A module calls another module only through that module's exported service: `DockTasksService` reads items, routes, shipments, and locations through `ItemsService`, `RoutesService`, `ShipmentsService`, and `LocationsService`, and never writes their collections. Only a request creates a DockTask; the consumer creates none.

If a step fails, the whole message is retried (§8). Every step sets values or moves a status forward only, so the steps that already ran write the same result again.

## 4. The actions

Each action is one API call. A scan task that is not `PENDING` is rejected. The scan does not create an Item. The work page lists every item still to handle. The barcode cell is empty until the first inbound assigns one (§12).

To move one item in or out of a dock, the pair of tasks (a scan and a photo) exists before the operator starts (§5). The operator calls scan with the scan task's id and the barcode, and photo with the photo task's id. Either call may come first. Neither call changes the item. When the second task is completed, that request commits the action (§3). There is no way to commit a scan without its photo. Assigning a barcode is a third call, used only when the item has none, and it publishes nothing. Manual pickup, manual delivery, and mark missing do not use a photo or a barcode.

### 4.1 Confirm pickup at the store

The operator confirms that the truck has taken the goods of one store–dock route, with `POST /dock-tasks/confirm` (§11). There is no barcode scan at the store and no photo.

Leaving the store is not a scan, so **no `DockTask` is written for it**. The request, for every expected item on that route that is still `CREATED`, creates the next pair at the dock (§5: `SCAN_INBOUND` and `PHOTO`, both `PENDING`) and publishes `dock.item.handled` with `action: MANUAL_PICKUP` and no `taskId`. The answer lists the created pair in `pendingTasks`.

The consumers then set:

| Target | Result |
| --- | --- |
| Item | `IN_TRANSIT`, `currentLegId` the leg, `currentLocationId` unchanged (still the store) |
| Row of the route | `leftAt` now |
| Stop 1 (store) | `COMPLETED` once every expected row has `leftAt`. `actualWindow.from` is now if it was empty, and `actualWindow.to` when it is `COMPLETED`. |
| Stop 2 (dock) | Stays `PENDING`. |
| Route | `IN_PROGRESS`. `actualWindow.from` is now if it was empty. |
| Leg A → A' | `IN_TRANSIT`. Its point 1 (`PICKUP`) follows the stop. |
| Root | `IN_TRANSIT`, unless some item is already `EXCEPTION` (§6). The root's `PICKUP` point follows the stop. |

A route that is not `PLANNED` cannot be picked up again.

### 4.2 Scan in at a dock

The operator chooses the dock and the route that arrives there. The waiting list shows, for each item, its scan task and its photo task (§5). What the operator does next depends on whether the item already has a barcode. A second barcode is never issued.

**No barcode yet.** This is the first inbound, the store–dock arrival at dock A'. The waiting row shows the item and an empty barcode. `POST /dock-tasks/barcode` takes `{ taskId }`, the id of the item's `PENDING` `SCAN_INBOUND` task. The caller is `SYS_ADMIN` or `DOCK_OPERATOR`. A task that is not a non-deleted `PENDING` `SCAN_INBOUND` is `404`.

If `Item.barcode` is already set, the call returns that value and writes nothing. If it is empty, the call generates `B-<nnnn>-<MMYY>` through `MetadataService` (key `BARCODE-<MMYY>`). `ItemsService` saves it on the Item. Routes need no copy: they read the barcode from the Item. It does not complete a task, does not create a task, and does not publish. A generated value that collides with an existing barcode, including a soft-deleted item, is not kept; the call answers `409` and leaves the item empty. The page prints a label from the item code, the barcode, the description, the unit, the weight, the shipment code, and the route number. The label is not stored. Printing again uses the same barcode.

The operator sticks the label and scans it with `POST /dock-tasks/scan`. The scanned value must be the barcode just assigned.

**Barcode already set.** Every later inbound, and a retry of a first inbound that already labeled the item, does not assign again. The operator scans the existing label. Reprinting prints the same barcode and writes nothing.

`POST /dock-tasks/scan` takes `{ taskId, barcode }`. `taskId` is a `PENDING` `SCAN_INBOUND` (or `SCAN_OUTBOUND`, §4.3) task. The barcode must equal the barcode of that task's own item. The call completes the scan task (`status: COMPLETED`, `completedAt`, `performedBy`). It does not change the item. When the photo task of the pair is already `COMPLETED`, the same request creates the next pair and publishes `dock.item.handled` (§3). Scanning a task that is already `COMPLETED` is not an error: it writes nothing and only checks the pair again, so a request that stopped before it published can be repeated. An item with no barcode cannot be scanned.

`POST /dock-tasks/photo` (§4.6) completes the photo task of the same pair. The order of the two calls does not matter.

When both tasks of the pair are `COMPLETED`, the request that completed the second one creates the next pair (§5) and publishes `dock.item.handled` with `action: SCAN_INBOUND`. The consumer then sets the item (§4.7):

| Field | Value |
| --- | --- |
| `status` | `AT_DOCK` |
| `currentLocationId` | This dock |
| `currentLegId` | Removed: the item is no longer on a leg |

The Routes consumer then recomputes the **destination stop** of this route (the stop whose `locationId` is the dock) from the row marks (`arrivedAt`):

| How many expected items are handled | Stop | Route | Leg of this item | Root point |
| --- | --- | --- | --- | --- |
| At least one, and at least one still not handled | `PROCESSING`. `actualWindow.from` is now if it was empty. | Stays `IN_PROGRESS`. | Stays as it was, unless every non-exception item of that leg is now `AT_DOCK` at this dock. Then the leg is `AT_DOCK` and its destination point is `COMPLETED`. | The matching `TRANSIT` point becomes `PROCESSING`. |
| Every expected item is handled | `COMPLETED`. `actualWindow.to` is now. | `COMPLETED`. `actualWindow.to` is now. | `AT_DOCK`. Its destination point is `COMPLETED`. | The matching `TRANSIT` point is `COMPLETED`. |

"Handled" for this stop means the row has `arrivedAt` (a committed scan-in at this dock on this route). An item already `EXCEPTION` is not expected, so it does not keep the stop open.

On a store–dock route this stop is the dock, and completing it finishes that route. On a dock–dock route this stop is dock B', and completing it finishes the shared route. One item finishing its own scan does not finish the route while another shipment on that route still has an item not handled.

### 4.3 Scan out at a dock

The operator chooses the dock and the route that leaves it. The pending outbound pairs exist because each item was scanned in (§5), so each of those items already has a barcode. The waiting table lists that barcode. The operator matches it with the camera or by typing, with `POST /dock-tasks/scan { taskId, barcode }`, and takes the photo with `POST /dock-tasks/photo`, in either order. When both tasks of the pair are `COMPLETED`, the request that completed the second one publishes `dock.item.handled` with `action: SCAN_OUTBOUND`, and the item becomes `IN_TRANSIT` with `currentLegId` equal to the outbound leg. `currentLocationId` stays this dock until a later scan-in or delivery confirms the next place. Outbound does not assign a barcode. Reprinting prints the one the item already has.

An item counts as scanned out only when both tasks are done. A pair with only one task done is not handled, so it still blocks the truck. The departure rule is otherwise unchanged.

The first committed scan-out on a route that is still `PLANNED` is what takes the route out of `PLANNED`: the Routes consumer sets `leftAt` on the row and the route to `IN_PROGRESS`. A half-done pair does not. A route that is not `PLANNED` does not accept another booking ([`business-workflows.md` §5](./business-workflows.md#5-routing)), so a truck that has started loading does not gain new shipments.

The truck may leave only when every expected item on the route has been handled at this dock. Handled here means either a committed scan-out (`leftAt` set) or a missing mark at this stop (§4.4). An item that is on the route but has no outbound pair yet (it was never scanned in) is still expected. It blocks departure until it is scanned out or marked missing. The screen shows those items as not ready. There is no automatic move onto the next morning or evening route.

| How many expected items are handled | Origin stop | Route | Legs that have at least one item now `IN_TRANSIT` |
| --- | --- | --- | --- |
| Some, not all | `PROCESSING` | `IN_PROGRESS` | Each such leg is `IN_TRANSIT`. Its origin point is `PROCESSING`. |
| All | `COMPLETED`, `actualWindow.to` now | Stays `IN_PROGRESS`. The route finishes at the destination, not at departure. | Those legs are `IN_TRANSIT`. Their origin points are `COMPLETED`. |

The destination stop stays `PENDING` until the first scan-in there. The root's point for the dock just left is `COMPLETED` only when every non-exception item of the booking has left it.

The last dock uses the same scan-out. The route is the dedicated dock–store route. Leaving the dock does not deliver the goods. The store is confirmed by §4.5.

### 4.4 Mark an item missing

The operator marks one expected item missing so the rest of the route can leave. `SYS_ADMIN`, `DOCK_MANAGER`, and `DOCK_OPERATOR` may do this. It is allowed whether or not the item was scanned in, and whether or not one task of its pair is already done. A photo is not required. Marking a pair that is half done abandons it: both tasks are completed, and the item does not move as a scan. The missing action is published by this call.

`POST /dock-tasks/missing` takes `{ routeId, locationId, itemId, note }`. The request writes:

| Write | Value |
| --- | --- |
| The open scan task and the open `PHOTO` task for this item, route, and location, if they exist | `COMPLETED`, `completedAt` now, `performedBy` the caller. This closes the work items so they no longer block the stop. |
| New DockTask | `type: EXCEPTION`, `status: COMPLETED`, `errorCode: MISSING`, `errorMessage` a short operator note, same `itemId`, `routeId`, `locationId`, and the leg ids of the task it closed. `metadata.reason: MISSING`. |

The request itself publishes one `dock.item.handled` with `action: MISSING` and the `EXCEPTION` task as `taskId`. It creates no next pair and does not check the pair: the open pair was closed with `metadata.reason: MISSING`, so a repeated scan or photo of it never commits. The consumer then sets the item to `EXCEPTION` (`currentLocationId` and `currentLegId` are left as they are, so the item stays where it was last confirmed), mark the row (`missingLocationId` is this stop), and recompute the blocked stop without that item.

The item is no longer expected on this route or on any later leg. The other items continue. The leg's own status follows §6, so one missing item does not freeze the items that already left. The root becomes `EXCEPTION`.

A `COMPLETED` task is never edited afterwards. Marking missing creates the `EXCEPTION` row; it does not rewrite a scan that already happened.

### 4.5 Confirm delivery at the store

The operator confirms that the goods of one dock–store route were handed over at store B, with the same `POST /dock-tasks/confirm`: a route that ends at a store is a delivery. There is no barcode scan at the store and no photo. Every expected item on that route must already be `IN_TRANSIT` on the last leg (they were scanned out of the last dock). Otherwise the call is rejected.

Handing over at the store is not a scan either: **no `DockTask` is written**. The request publishes `dock.item.handled` with `action: MANUAL_DELIVERY` and no `taskId` for every expected item. No next pair follows.

The consumer then sets the item to `DELIVERED` (`currentLocationId` store B, `currentLegId` removed), the row's `arrivedAt`, the destination stop and the route to `COMPLETED`, the last leg to `DELIVERED`, and that leg's `DROPOFF` point to `COMPLETED`. The root's `DROPOFF` point is `COMPLETED`. The root itself is `DELIVERED` only when no item of the booking is `EXCEPTION` (§6).

### 4.6 Photograph an item

The photo is a task of its own, created `PENDING` together with its scan task (§5). `POST /dock-tasks/photo` takes `taskId`, the id of that `PHOTO` task, and the file. The task must be a non-deleted `PENDING` `PHOTO` task, otherwise `404`. A task that is already `COMPLETED` is not an error and gets no second file: the call only checks the pair again, as for a scan (§3). The call does not need a barcode match first; the two tasks of a pair may be done in either order.

The file is a JPEG or PNG, at most 10 MB, checked by its media type and its first bytes. The request checks the broker before it writes (`503`, nothing stored). It then writes the file under `POD_DIR` as `<photo task id>.jpg` or `.png`, completes the `PHOTO` task (`status: COMPLETED`, `completedAt` now, `performedBy` the caller, `metadata.podPath` the file path), and, when the scan task of the pair is also `COMPLETED`, creates the next pair and publishes `dock.item.handled` (§3). `POD_DIR` defaults to `uploads/pod` under `backend/` and is not committed. There is no object store. The file is removed if the update fails. There is no skip.

Until the scan task of the pair is also `COMPLETED`, the item is unchanged, no next pair exists, and nothing is published.

### 4.7 What each service does with an action

The request publishes `dock.item.handled` with an `action`, the `taskId` that decided it (the scan task of a pair, or the missing task; none for a pickup or a delivery), and the item, route, location, leg, and root ids. The three services read only that message and the data of their own module.

| `action` | Item `status` | Item `currentLocationId` | Item `currentLegId` | Route row mark |
| --- | --- | --- | --- | --- |
| `MANUAL_PICKUP` | `IN_TRANSIT` | unchanged | the leg | `leftAt` |
| `SCAN_INBOUND` | `AT_DOCK` | the task's location | removed | `arrivedAt` |
| `SCAN_OUTBOUND` | `IN_TRANSIT` | unchanged | the leg | `leftAt` |
| `MANUAL_DELIVERY` | `DELIVERED` | the task's location | removed | `arrivedAt` |
| `MISSING` | `EXCEPTION` | unchanged | unchanged | `missingLocationId` the task's location |

The route row marks are written by `RoutesService` when the consumer runs, never by a request.

**The item never goes backwards.** `ItemsService` writes the item only from the state the action expects. A message that arrives twice, or late after the item has moved on, matches nothing and is skipped without an error:

| `action` | The item must be |
| --- | --- |
| `MANUAL_PICKUP`, `SCAN_OUTBOUND` | `CREATED` or `AT_DOCK`, with `currentLocationId` equal to the task's location |
| `SCAN_INBOUND`, `MANUAL_DELIVERY` | `IN_TRANSIT`, with `currentLegId` equal to the leg of the message |
| `MISSING` | anything but `DELIVERED` or `EXCEPTION` |

An item that does not exist is still an error and goes through the retry path (§8). A skipped item step does not stop the consumer: the route and shipment steps still run, and they only move statuses forward.

## 5. When the next tasks are created

The request that completes an action (§3) creates the next pair before it publishes `dock.item.handled`. A pair is a scan task and a `PHOTO` task, both `PENDING`, with the same `itemId`, `routeId`, and `locationId`. The consumer creates no task. The request lists the pair in `pendingTasks`, so the dock screen shows the next job at once, even while the queue is down.

| Action that just committed | Next pair (scan task + `PHOTO` task) | `routeId` | `locationId` | Leg fields |
| --- | --- | --- | --- | --- |
| Pickup at store A | `SCAN_INBOUND` + `PHOTO` | The store–dock route | Dock A' | `shipmentId` and `inboundLegId` = leg A → A' |
| Scan in at dock A', and a later leg exists | `SCAN_OUTBOUND` + `PHOTO` | The route of the next leg (the shared dock–dock route, or the dock–store route when there is no middle leg) | Dock A', the dock the item is in | `shipmentId` and `outboundLegId` = that next leg |
| Scan out at dock A' toward dock B' | `SCAN_INBOUND` + `PHOTO` | The same dock–dock route | Dock B' | `shipmentId` and `inboundLegId` = leg A' → B' |
| Scan in at dock B' | `SCAN_OUTBOUND` + `PHOTO` | The dock–store route | Dock B' | `shipmentId` and `outboundLegId` = leg B' → B |
| Scan out at dock B' toward store B | None. The store is confirmed manually. | | | |
| Mark missing | None | | | |
| Confirm delivery | None | | | |
| Scan or photo alone, pair not complete | None | | | |
| Assign a barcode | None. The item gains `barcode`. | | | |

The next leg and the route that carries it come from `ShipmentsService` and `RoutesService`; `DockTasksService` does not read their collections.

A pair is inserted only if the item has no non-deleted task, in any status, with the same `type`, `routeId`, and `locationId`. A request that is repeated, and two requests that finish the two tasks of a pair at the same moment, must not create a second pair, and must not create a pair again after the first one was completed.

`shipmentId` on a DockTask is the leg this task is about, and that leg is one of the route's `shipmentIds`. `SCAN_INBOUND` always has `inboundLegId` set to that leg and `outboundLegId` null. `SCAN_OUTBOUND` always has `outboundLegId` set and `inboundLegId` null. A `PHOTO` task copies `shipmentId`, `inboundLegId`, and `outboundLegId` from its scan task. `EXCEPTION` copies the leg ids of the task it closed.

## 6. How a leg and the root get their status

The shipments consumer (`ShipmentStatusService`) sets a leg from that leg's own items. Items in `EXCEPTION` are left out of the "all items" checks. They do not hold the other items back.

| Condition | Leg status |
| --- | --- |
| Every item of the leg is `EXCEPTION` | `EXCEPTION` |
| Every item that is not `EXCEPTION` is `DELIVERED` | `DELIVERED` |
| Every item that is not `EXCEPTION` is `AT_DOCK` at this leg's destination | `AT_DOCK` |
| Any item that is not `EXCEPTION` is `IN_TRANSIT` on this leg | `IN_TRANSIT` |
| Otherwise | `CREATED` |

The root is one status for the whole booking:

| Condition, first match wins | Root status |
| --- | --- |
| Any item is `EXCEPTION` | `EXCEPTION` |
| The last leg is `DELIVERED` | `DELIVERED` |
| Any leg is `IN_TRANSIT` | `IN_TRANSIT` |
| Any leg is `AT_DOCK` | `AT_DOCK` |
| Otherwise | `CREATED` |

A booking can therefore be `EXCEPTION` while some of its items are still moving or already `DELIVERED`. The item rows are what show which packages continued. The root status is the signal that the booking needs attention.

Delivery points on the root follow the same hops. A point becomes `PROCESSING` when its leg has started that hop and `COMPLETED` when the leg has finished it. `actualWindow.from` is set the first time the point leaves `PENDING`. `actualWindow.to` is set when the point becomes `COMPLETED`. Points of later hops stay `PENDING`.

Statuses do not move backwards. A second run of the same message writes the same values.

## 7. Worked example

One booking, two boxes, different provinces. Both boxes stay together until box 2 is marked missing at dock A'. Each "Scan in" and "Scan out" row is the moment both tasks of that item's pair (scan and photo) are `COMPLETED`, in either order, and the consumer has run. One task alone changes none of these cells.

| Step | Box 1 | Box 2 | Route of this step | Leg of this step | Root |
| --- | --- | --- | --- | --- | --- |
| Booked | `CREATED` at store A | `CREATED` at store A | All three `PLANNED` | All `CREATED` | `CREATED` |
| Confirm pickup | `IN_TRANSIT` on leg 1 | `IN_TRANSIT` on leg 1 | Store–dock `IN_PROGRESS`, store stop `COMPLETED` | Leg 1 `IN_TRANSIT` | `IN_TRANSIT` |
| Scan in box 1 at A' | `AT_DOCK` at A' | still `IN_TRANSIT` | Destination stop `PROCESSING` | Leg 1 stays `IN_TRANSIT` | `IN_TRANSIT` |
| Scan in box 2 at A' | `AT_DOCK` at A' | `AT_DOCK` at A' | Store–dock `COMPLETED` | Leg 1 `AT_DOCK` | `AT_DOCK` |
| Scan out box 1 at A' | `IN_TRANSIT` on leg 2 | `AT_DOCK` at A', outbound pair still `PENDING` | Shared route `IN_PROGRESS`, origin stop `PROCESSING`. No new booking can join. | Leg 2 `IN_TRANSIT` | `IN_TRANSIT` |
| Mark box 2 missing | unchanged | `EXCEPTION`, still last seen at A' | Origin stop `COMPLETED` because every expected item is now handled. Box 2 is no longer expected. | Leg 2 stays `IN_TRANSIT` | `EXCEPTION` |
| Scan in box 1 at B' | `AT_DOCK` at B' | `EXCEPTION` | Shared route `COMPLETED` | Leg 2 `AT_DOCK` | `EXCEPTION` |
| Scan out box 1 at B' | `IN_TRANSIT` on leg 3 | `EXCEPTION` | Dock–store route `IN_PROGRESS` | Leg 3 `IN_TRANSIT` | `EXCEPTION` |
| Confirm delivery | `DELIVERED` at store B | `EXCEPTION` | Dock–store route `COMPLETED` | Leg 3 `DELIVERED` | `EXCEPTION` |

If box 2 had also been delivered, the root at the last row would be `DELIVERED`.

## 8. RabbitMQ

One exchange and one queue carry a dock action to the modules. Excel booking uses two more queues on the same exchange, `crossdock.booking` and `crossdock.planning`. The dock consumer does not read them ([`business-workflows.md` §4.5](./business-workflows.md#45-bulk-booking-from-excel)).

| Name | Kind | Durable | What it does |
| --- | --- | --- | --- |
| `crossdock.events` | topic exchange | yes | Receives every event. A request publishes here. No consumer binds to the exchange directly. |
| `crossdock.item-handled` | queue | yes | Bound to `dock.item.handled`. One consumer, `ItemHandledConsumer` in `dock-tasks`, prefetch 1. Runs the three steps of §3. Acks only after all three succeeded. |
| `crossdock.dlx` | direct exchange | yes | Dead-letter exchange of `crossdock.item-handled`, `crossdock.booking`, and `crossdock.planning`. |
| `crossdock.item-handled.dlq` | queue | yes | Bound to `crossdock.dlx` with routing key `crossdock.item-handled.failed`. No consumer. A person inspects messages that failed 3 times. |

`dock.item.handled` is published when an action is complete (§3): by the scan or photo request that completes the second task of a pair, by the missing request, and by the pickup and delivery requests. Nothing else is published. Message body, JSON, ids only:

```json
{
  "eventId": "01ARZ3NDEKTSV4RRFFQ69G5FAW",
  "occurredAt": "2026-11-13T07:30:01.000Z",
  "action": "SCAN_INBOUND",
  "taskId": "01M4GVJ9TMCR0DTRTXG3JHTPHW",
  "itemId": "01M4GVJ9TMCR0DTRTXG3JHTPHV",
  "routeId": "01M4GVJ9TMCR0DTRTXG3JHTPHS",
  "locationId": "01M4GVJ9TMCR0DTRTXG3JHTPHT",
  "legId": "01M4GVJ9TMCR0DTRTXG3JHTPHX"
}
```

The ids above are examples of the shape only.

`action` is `SCAN_INBOUND`, `SCAN_OUTBOUND`, `MANUAL_PICKUP`, `MANUAL_DELIVERY`, or `MISSING`. `taskId` is the task that decided the action: the scan task of a pair, or the `EXCEPTION` task; it is `null` for `MANUAL_PICKUP` and `MANUAL_DELIVERY`, which write no task. `legId` is the leg (child shipment) of that task. The booking is not in the message: it is `Item.shipmentId`. `eventId` is a new ULID for the log line. It is not stored in a collection. No step needs it to be idempotent.

Retry and dead letter exist once, in `RabbitMqService.consume`: a failing consumer publishes the body again with the header `x-retry` increased by 1, to the same routing key. After the third failure the body goes to `crossdock.dlx` with the `failed` routing key, and the original message is acked. It is never requeued forever. A booking or planning consumer may add its own step after the last failure (§4.5 of the business workflows).

**Running a message twice.** Every step sets values or moves a status forward, so a second run writes the same result. A message can run twice in three ways: a retry after a step failed, a scan or photo request that is repeated, and two requests that finish the two tasks of a pair at the same moment (each loads the pair, sees it complete, and publishes). The next pair is created only when no task with the same `itemId`, `routeId`, `locationId`, and `type` exists in any status (§5), so it is created once. The item step ignores a message whose action the item is already past (§4.7), and the route and shipment steps only move forward, so the second run is harmless.

**No replay.** A task is saved before its message is published. If the publish fails, the request answers `503` and the operator repeats it. If the process stops between the two, the operator repeats the scan or the photo; the repeat finds the pair complete and publishes. Nothing is scanned for missed work at startup.

The connection string comes from `RABBITMQ_URL`. There is no default that hides a missing variable: if the variable is absent (or the broker cannot be reached at startup), the process starts and the dock actions that publish answer `503` with a message that names `RABBITMQ_URL`, before they write anything. The barcode assign does not publish, so it does not check the broker. A single booking, login, and the read APIs do not need the broker. The Excel upload does, and it answers `503` before it stores a batch when the broker is down.

The broker is part of local infrastructure: RabbitMQ on `127.0.0.1:5673`, management UI at `http://localhost:15673` (guest / guest). `RABBITMQ_URL` is `amqp://guest:guest@localhost:5673`. When the variable is set, the API connects at startup and declares the exchanges `crossdock.events` and `crossdock.dlx`, the queue `crossdock.item-handled` with its dead-letter queue (dead-letter exchange `crossdock.dlx`, dead-letter routing key `crossdock.item-handled.failed`), and the binding, all durable. The same service also declares `crossdock.booking`, `crossdock.booking.dlq`, `crossdock.planning`, and `crossdock.planning.dlq` for bulk booking. `RabbitMqService`, in the `messaging` module, is the only place that declares them. A single booking does not publish `shipment.booked`. Earlier versions of this flow used the queues `crossdock.rollup`, `crossdock.dock-tasks`, `crossdock.items`, `crossdock.routes`, and `crossdock.shipment-status` (and their dead-letter queues); they no longer exist, and a developer who has them in a local broker deletes them in the management UI.

## 9. What this flow does not do

- It does not scan at the store. Pickup and delivery are the two manual confirmations.
- It does not create tasks at booking time.
- It does not move a missed item onto the next slot by itself.
- It does not change `driverName` or `vehiclePlate`. A request does not write the route. The marks `leftAt`, `arrivedAt`, and `missingLocationId` on a route row are written only by `RoutesService` when the consumer runs. Assigning a barcode writes only the Item.
- It does not accept a barcode on a booking, and it does not replace a barcode that is already set.
- It does not accept an anonymous caller. Every dock action requires a token with a dock role, and `performedBy` is the caller's id. Only a route's `createdBy`, written at booking, is still the placeholder ULID.
- It does not store a photo on the scan task, and it does not use an object store. A `PHOTO` task stores `metadata.podPath` as a local path (§4.6).
- It does not change the item, create the next pair, or publish when only one task of a pair is done.
- It does not let a module write another module's collection. The `dock-tasks` module writes `dock_tasks`; items, routes, and shipments are written only by their own services (§3).
- It does not store the printed label. The label is drawn in the browser from the barcode and the item fields.
- It does not add a collection for events, photos, or queues.
- It does not replay anything at startup. A request that stopped before it published is repeated by the operator (§3, §8).
- It does not add a queue or a consumer per module. One message, one consumer, three service calls.

## 10. Notes for an implementing agent

- Put the dock actions in the dock-tasks module, with the one function that finishes every action (check the pair, create the next pair, publish). Put the one consumer, `ItemHandledConsumer`, next to them; it calls `ItemsService`, `RoutesService`, and `ShipmentStatusService`. Put `RabbitMqService`, the queue and routing-key names, and the event type in the `messaging` module. Do not add a generic event bus, a repository layer, or a task factory.
- The scan request returns after it completed the scan task and, when the pair is complete, created the next pair and attempted the publish. The photo request returns after the file was stored, the `PHOTO` task was completed, and the same check ran. The assign request returns after `ItemsService` and `RoutesService` stored the code and publishes nothing. None of them updates an item, a route, or a shipment.
- Reject a scan whose task is not a `PENDING` scan task, or whose barcode is not the barcode of the task's own item. Reject a photo unless its task is a `PHOTO` task. A `COMPLETED` scan or photo task is accepted and only checks the pair again.
- Reject confirm-pickup unless the route is `PLANNED` and is a store–dock route. Reject confirm-delivery unless every expected item of that dock–store route is `IN_TRANSIT` on the last leg.
- Keep Swagger on the new endpoints, and add the tests around the tables in §4 and §6: one item does not complete a shared route; a missing item lets the other items leave; the root becomes `EXCEPTION`; scan then photo and photo then scan commit the same result; a scan or photo repeated, or a message delivered twice, does not create a second pair or move a status backwards; one task of a pair alone changes nothing.
- Update this file if an implementation has to deviate from it.

## 11. Implementation

The backend implements this flow. Each endpoint requires a token (`401` without a valid one) and one of the roles below (`403` otherwise).

| Endpoint | Roles | Body | Published |
| --- | --- | --- | --- |
| `POST /dock-tasks/confirm` | `SYS_ADMIN`, `DOCK_MANAGER` | `{ routeId }` | `dock.item.handled` per item. A route that starts at a store is picked up (`MANUAL_PICKUP`, §4.1): no task is written and the scan-in and photo pair is created. A route that ends at a store is delivered (`MANUAL_DELIVERY`, §4.5): no task is written. |
| `POST /dock-tasks/barcode` | `SYS_ADMIN`, `DOCK_OPERATOR` | `{ taskId }`, the `PENDING` `SCAN_INBOUND` task | none. Sets `barcode` when the item has none. Returns the existing value otherwise. |
| `POST /dock-tasks/scan` | `SYS_ADMIN`, `DOCK_OPERATOR` | JSON: `taskId`, `barcode`. No photo. | `dock.item.handled` when the `PHOTO` task of the pair is already `COMPLETED` |
| `POST /dock-tasks/photo` | `SYS_ADMIN`, `DOCK_OPERATOR` | multipart: `taskId` (the `PHOTO` task), file `photo` | `dock.item.handled` when the scan task of the pair is already `COMPLETED` |
| `POST /dock-tasks/missing` | `SYS_ADMIN`, `DOCK_MANAGER`, `DOCK_OPERATOR` | `{ routeId, locationId, itemId, note }` | `dock.item.handled` (`MISSING`) |
| `GET /dock-tasks?locationId=&routeId=` | `SYS_ADMIN`, `DOCK_MANAGER`, `DOCK_OPERATOR` | none; returns every task of the route at that Location, `PENDING` and `COMPLETED`, oldest first. There is no `status` parameter (`400` if sent). | none |

Assign answers `200` with `{ barcode }`. Confirm, scan, photo, and missing answer `201` with `{ completedTasks, pendingTasks }`: `completedTasks` holds the tasks the call completed or created `COMPLETED`, and `pendingTasks` lists the scan and `PHOTO` tasks the call created (after a pickup, or after the call that completed the second task of a pair) and is otherwise empty. The photo answer has no `photo` field: its `PHOTO` task is in `completedTasks`. `GET /dock-tasks` returns, for each task, `task` (with `id`, `type`, and `status`), `itemCode`, `barcode`, `shipmentCode`, `description`, `itemUnit`, `weight`, and `weightUnit`. There is no `scannedAt`. The work page pairs the scan task and the `PHOTO` task of one item (§12). Task numbers come from `MetadataService.nextBusinessCode(DOCK_TASK)`.

**Order of the checks.** A request is validated first (`400` for the body, `404` for an unknown route, task, Location, or item, `409` for a state the action does not accept). A request that publishes checks the broker (`503`) before it writes. The barcode assign does not check the broker. A request that fails a check writes nothing.

**What the code adds to §4.**

- Confirm looks at the two ends of the route: a store at the origin means pickup, a store at the destination means delivery, and a route with a store at neither end is `409` ("has no store at either end"). Pickup takes the route's items that are still `CREATED`. A retried pickup therefore skips the items it already took, and answers `409` when none is left.
- Assign: the task must be a non-deleted `PENDING` `SCAN_INBOUND` (`404` otherwise). An item that already has `barcode` is returned as it is. An empty one receives `B-<nnnn>-<MMYY>`, which `ItemsService` stores on the Item. The routes read it from there. A duplicate barcode is `409` and the item stays empty. The call publishes nothing.
- Scan: a task that is not a non-deleted `SCAN_INBOUND` or `SCAN_OUTBOUND` is `404`. A barcode that is not the barcode of the task's item is `409`, and an item with no barcode yet is `404`. A task whose item is already `EXCEPTION` is `409`. A `COMPLETED` task is not rejected: it is left as it is and the pair is checked again. The call writes no file and does not change the item.
- Photo (§4.6): the photo is checked first (`400` when it is missing or not a JPEG or PNG, `413` above 10 MB). The call then checks the broker (`503` before any write) and the task (`404` unless it is a non-deleted `PHOTO`). For a `PENDING` task the file is written, then the task is completed; the file is removed again if the update fails. For a `COMPLETED` task no file is written and the pair is checked again.
- Missing: `DOCK_OPERATOR` is allowed, with `SYS_ADMIN` and `DOCK_MANAGER`. The Location must be a stop of the route and the item must have a row on the route (`404`). An item that is already `EXCEPTION` or `DELIVERED` is `409`. When the item has no open task there, the leg ids follow the stop: the destination stop sets `inboundLegId`, the origin stop sets `outboundLegId`.
- Delivery answers `409` when an expected item is not `IN_TRANSIT` on its leg yet, and also when the route has no expected item left.
- If the publish fails after the writes, the request answers `503`. The task is saved; repeating the request publishes (§3, §8).

**How the three services read §4 and §6.** Each works from the message and from its own module's data, so running a message twice writes the same values.

- `ItemsService.applyHandled` sets the item as in §4.7.
- `RoutesService.applyHandled` sets the mark on the row of `itemId` and `legId` and reads the items' `EXCEPTION` state through `ItemsService`. A stop stays `PENDING` until it is touched: a row has `leftAt` (origin) or `arrivedAt` (destination) there, or `missingLocationId` is the stop. It is `COMPLETED` when every expected row is handled there, otherwise `PROCESSING`. The route leaves `PLANNED` only when a row has really left its origin or arrived at its destination. A missing mark alone does not start a route. The route is `COMPLETED` when its destination stop is.
- `ShipmentStatusService.apply` recomputes every leg of the route `routeId` (a shared route has many) and the roots of those legs, from the route (read through `RoutesService`: row marks, stop statuses and windows) and the items (read through `ItemsService`). "`AT_DOCK` at this leg's destination" (§6) means the row has `arrivedAt` for this leg. An item that has already left on the next leg still counts as arrived, so leg 1 stays `AT_DOCK` while its items travel on. When the destination is the booking's `DROPOFF` point, the arrival is the manual delivery and the leg becomes `DELIVERED`.
- A leg's origin point follows the route's origin stop once one of its items has left. Its destination point stays `PENDING` until every non-exception item of the leg has arrived, and is then `COMPLETED`.
- A root point at one of the route's stops follows that stop once an item of this booking has left or arrived there. On a shared route it therefore completes with the stop, which is never earlier than the moment every item of the booking has been handled there.
- The root follows the table in §6 with one reading of "forward": `IN_TRANSIT` and `AT_DOCK` alternate hop by hop, while `EXCEPTION` and `DELIVERED` are never left and `CREATED` is never returned to.
- A message that names an item, a leg, or a route that is not on the route fails the consumer. It goes through the retry and the dead-letter path of §8.

## 12. Dock desk

A person works at one cross-dock. The route list is how they find a trip. The dock desk is where they handle the goods of that trip at their own dock. The dock list and the work page are built. The work page lists every item still to handle, barcode included, then matches a barcode and takes the photo; when both are done the item is committed. `DOCK_OPERATOR` may scan, photograph, and mark missing. This section does not add a collection.

**Which routes belong to a dock.** A route has two stops. At location L:

- Inbound: `toLocationId` is L. The work here is scan in (§4.2).
- Outbound: `fromLocationId` is L. The work here is scan out (§4.3).

A dock–dock route is outbound at its origin dock and inbound at its destination dock. Confirm pickup and confirm delivery happen at the stores, so they stay on the route page. They are not actions of the dock desk.

The dock desk has no endpoint of its own. It asks `GET /routes` with one more filter: `toLocationId=L` for the inbound routes of the dock L, `fromLocationId=L` for its outbound routes. The other filters are the ones of the route list: `status`, `routeNumber`, `serviceDate`, `slot`, `page`, `limit`. Sort stays `appointment.from` ascending, then `id`. A Location that is not a cross-dock is not an error: nothing matches. Like the rest of `GET /routes`, the list is public.

Each row is a route summary. Beside `id`, `routeNumber`, `status`, `serviceDate`, `slot`, `appointment` and `shipmentCount` (`shipmentIds.length`), it has the two ends `from` (stop 1) and `to` (stop 2). Each end is `{ id, name, type, province, stopStatus, pendingTaskCount }`:

| End field | Meaning |
| --- | --- |
| `id`, `name`, `type`, `province` | The Location. A missing Location keeps its id and has null name, type and province. |
| `stopStatus` | Status of the route stop at this Location (`PENDING` when the route has no stop there). |
| `pendingTaskCount` | Non-deleted `PENDING` dock tasks of this route at this Location. |

The dock row is derived by the screen from the end that is the dock L. Inbound (L is `to`): the other end is `from`, and `stopStatus` and `pendingTaskCount` are those of `to`. Outbound (L is `from`): the other end is `to`, and they are those of `from`.

The Locations of the page are loaded with one `find({ id: { $in } })`. The pending counts are loaded with one query grouped by `routeId` and `locationId`, using the index on `routeId`, `locationId`, and `status`. No scan behavior changes.

**Screen.** `/docks` lists `CROSS_DOCK` locations from `GET /locations?type=CROSS_DOCK`. `/docks/:locationId` shows the inbound list (`GET /routes?toLocationId=`) and the outbound list (`GET /routes?fromLocationId=`). A row opens `/docks/:locationId/routes/:routeId?direction=inbound` or `outbound`; this `direction` is only a parameter of the screen's own URL, it tells the work page which end of the route is the dock, and it is not sent to the API.

The work page is where a dock handles one route. Each call carries the id of the task it works on (`taskId`), not a route and a barcode to be matched to a task. It calls `POST /dock-tasks/barcode`, `POST /dock-tasks/scan`, `POST /dock-tasks/photo`, and `POST /dock-tasks/missing`. It does not call pickup or delivery. Confirm pickup and confirm delivery stay on the route detail. Scan-in and scan-out stay on this page. The printed label is produced in the browser and is not uploaded.

- The heading is the route number, the direction, the other end, and `stopStatus`.
- When the logged-in user is `SYS_ADMIN`, `DOCK_MANAGER`, or `DOCK_OPERATOR`, the page loads `GET /routes/:id` and, once, `GET /dock-tasks` (all statuses together). Anyone else sees the heading and the text that they cannot work this dock. Those requests are not sent.
- `SYS_ADMIN` and `DOCK_OPERATOR` get the **Assign & scan** and **Scan in / Scan out** tiles, the **Photo** tile, the barcode camera, the typed barcode, the photo camera, Bulk scan, and the **Missing** tile. `DOCK_MANAGER` sees the cards, Reprint, and the **Missing** tile; its scan and photo tiles are disabled, and it has no camera or Bulk scan. Pickup and delivery stay off this page.
- Under the heading, one progress line counts the items of this route at this dock: to label, to scan, photo due, done. An item is "to scan" while its scan task is `PENDING`, and "photo due" while its `PHOTO` task is `PENDING`; both can be true at once. "Done" counts finished and missing items. No second progress for shipments.
- **Cards.** The page is a list of shipment cards, one per leg shipment of the route that has an item here, in the order of `shipmentIds`. A card header is a numbered badge (1, 2, …), the shipment code, and the item count. Under it are two label/value lines: **Customer** (the booking's customer name, "–" when unknown) and **Last stop** (the name and province of the booking's final drop-off store, "–" when unknown). `GET /routes/:id` gives both on each shipment: `customerName` and `lastStop` `{ id, name, address }`. A thin rule separates the header from the item rows. No ULID is shown.
- **Item rows.** Each row is one item: its code in bold, a muted line with description, unit, and weight, the barcode in a monospace font with a small **Reprint** link when it has one (no API call), and three square tiles. The tiles sit on the right of the row from 640px up and in a three-column grid under the item text below that. A row is the pair of one item: its scan task and its `PHOTO` task, found in `GET /dock-tasks` by the same `itemId`.
- **Tiles.** Each tile has a caption above it and an icon in it. A tile to do has a dashed border and a red dot. A tile that is done has a solid green border and a check, has no dot, and is disabled. The size of a tile does not change with its state, and it is at least 56px high.
  - The first tile is **Scan in** (inbound) or **Scan out** (outbound), and it is **Assign & scan** while an inbound item has no barcode yet. It is done when the scan task is `COMPLETED`.
  - The second tile is **Photo**. It is done when the `PHOTO` task is `COMPLETED`.
  - The third tile is **Missing**. It has no done state.
  - The scan and photo tiles are independent: both are live at any time for a user who may scan, and either order finishes the item. The API accepts either order.
- **Assign & scan** sends `POST /dock-tasks/barcode` with the scan task's id, shows the barcode on the row, prints the label, and then opens the scanner for that item, as **Scan in** does. From then on the first tile is **Scan in**. **Scan in / Scan out** opens the scanner for that item only and sends `{ taskId, barcode }` with the scan task's id. **Photo** opens the photo camera for that item and sends the `PHOTO` task's id. The label is unchanged: item code, a Code 128 of the barcode, the barcode text, description, unit, weight, shipment code, and route number. Nothing runs until a tile is pressed.
- **Not arrived** items, outbound only, are rows in the same card, marked "Not arrived". Their scan and photo tiles are disabled and have no dot. Their **Missing** tile works. They still block departure (§4.3). An inbound page has none.
- A **finished** item (both tasks `COMPLETED`) stays in its card with both tiles checked, muted text, and a "Scanned" badge. A **missing** item stays in its card as a muted row with a red "Missing" badge and no tiles. The page does not keep a separate done list.
- The scanner is closed until a scan starts. When it is open it is the first block under the heading, full width of the page, before the cards. The video and the photo preview use the full width (`max-width` is not 480px on this page). **Can't scan** sits on that block and replaces the video with one text field. **Done** closes the scanner. One camera runs at a time. Leaving the page stops every track.
- **Scan in / Scan out** accepts only that row's barcode. **Bulk scan** is a bar fixed to the bottom of the page, labeled "Bulk scan in" or "Bulk scan out", shown only when some row has a `PENDING` scan task and a barcode, and the user may scan. It opens the same full-width scanner and leaves it open. Each code is matched only to such a row of this route. A match sends `POST /dock-tasks/scan` with the id of that item's scan task and checks that row's first tile. Any other code shows "Not on this route" and does not write. The same code within one second is ignored. Bulk scan does not assign a barcode and does not take a photo.
- `201` from a scan checks the first tile and does not reload stop status on its own. `401`, `403`, `400`, `404`, `409`, and `503` leave the cards as they were and show the error on the scanner. After an error the camera stays closed until **Scan again**, except during bulk scan, where it stays open so the next item can be read.
- **Photo** uses the same top block. There is no **Skip**. The shutter makes an `image/jpeg` blob. The preview offers **Retake** and **Save**. Save sends `POST /dock-tasks/photo` with the `PHOTO` task's id. `201` completes only that task and checks the **Photo** tile. When that finishes the item, the request has already created the next pair, and the `201` lists it in `pendingTasks`; the page also reloads `GET /dock-tasks`, so the next pair shows even if the answer is ignored. The statuses come from the consumer a moment later: the reload that follows a `201` that finishes an item, or marks missing, repeats every 500 ms, at most six times, and refreshes `GET /dock-tasks` as well as `stopStatus`; it stops when `stopStatus` changes. The page does not write a status itself.
- **Missing** opens one note inside that row. One note is open at a time. Save sends `POST /dock-tasks/missing`. The note is required. `201` turns the row into a "Missing" row and reloads the same way. An item with no barcode can still be marked missing. A finished item cannot.
