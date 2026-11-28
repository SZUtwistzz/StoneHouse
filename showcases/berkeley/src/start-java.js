import { mountCourse } from "./main.jsx";
import coursework from "./content/java-coursework.js";
import projects from "./content/java-projects.js";

mountCourse({ ...coursework, ...projects });
