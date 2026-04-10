import express from "express";
import cors from "cors";
import InstaRouter from "./routes/Insta.Router";

const app = express();
const PORT = Number(process.env.PORT) || 3131;

app.use(cors());
app.use(express.json());

// routes
app.use("/api", InstaRouter);

app.listen(PORT, () => {
  console.log(`Server running at http://localhost:${PORT}`);
});