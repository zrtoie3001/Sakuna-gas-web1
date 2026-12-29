const router = require("express").Router();
const ctrl = require("../controllers/maintenanceCostController");
const { requireAuth } = require("../middleware/auth");
const ah = fn => (req, res, next) => fn(req, res, next).catch(next);

router.get("/", requireAuth, ah(ctrl.list));
router.post("/", requireAuth, ah(ctrl.create));
router.put("/:id", requireAuth, ah(ctrl.update));
router.delete("/:id", requireAuth, ah(ctrl.remove));

module.exports = router;
