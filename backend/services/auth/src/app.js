import "dotenv/config";
import express from "express";
import morgan from "morgan";
import cookieParser from "cookie-parser";
import authRouter from "../router/auth.router.js"

const app = express();

app.use(morgan("dev"));
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(cookieParser());

  app.get("/_status/readyz",(req,res)=>{
    res.status(200).json({status:'ok'})
  })
  
   app.use('/api/auth',authRouter);

  app.get("/_status/healthz",(req,res) => {
    res.status(200).json({status:'ok'});
   })

    export default app;