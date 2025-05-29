/*********************************************************************
 * Software License Agreement (BSD License)
 *
 *  Copyright (c) 2021, PickNik Robotics
 *  All rights reserved.
 *
 *  Redistribution and use in source and binary forms, with or without
 *  modification, are permitted provided that the following conditions
 *  are met:
 *
 *   * Redistributions of source code must retain the above copyright
 *     notice, this list of conditions and the following disclaimer.
 *   * Redistributions in binary form must reproduce the above
 *     copyright notice, this list of conditions and the following
 *     disclaimer in the documentation and/or other materials provided
 *     with the distribution.
 *   * Neither the name of PickNik Robotics nor the names of its
 *     contributors may be used to endorse or promote products derived
 *     from this software without specific prior written permission.
 *
 *  THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS
 *  "AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT
 *  LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS
 *  FOR A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE
 *  COPYRIGHT OWNER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT,
 *  INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING,
 *  BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES;
 *  LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER
 *  CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT
 *  LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN
 *  ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE
 *  POSSIBILITY OF SUCH DAMAGE.
 *********************************************************************/
/* Author: Shahwaz Khan */
/* Modified from original code by David V. Lu */

#include "robot_description_setup_framework/qt/rviz_panel.hpp"
#include <memory>
#include <moveit/kinematics_base/kinematics_base.h>
#include <moveit_setup_framework/data/srdf_config.hpp>
#include <moveit_setup_framework/data/urdf_config.hpp>
#include <qboxlayout.h>
#include <rviz_rendering/render_window.hpp>
#include <urdf_parser/urdf_parser.h>

namespace robot_description::setup_framework
{
RVizPanel::RVizPanel(QWidget* parent,
                     const rviz_common::ros_integration::RosNodeAbstractionIface::WeakPtr& node_abstraction)
  : QWidget(parent)
  , parent_(parent)
  , robot_model_display_(nullptr)
  , node_abstraction_(node_abstraction)
  , node_(node_abstraction_.lock()->get_raw_node())
{
  logger_ = std::make_shared<rclcpp::Logger>(node_->get_logger().get_child("RVizPanel"));
  robot_config_ = std::make_shared<SimpleRobotConfig>();

  robot_description_pub_ = node_->create_publisher<std_msgs::msg::String>("robot_description", rclcpp::QoS(1).transient_local());
}

void RVizPanel::initialize()
{
  // Initialize rviz_render_panel_
  rviz_render_panel_ = std::make_unique<rviz_common::RenderPanel>();
  rviz_render_panel_->setMinimumWidth(300);
  rviz_render_panel_->setSizePolicy(QSizePolicy::Expanding, QSizePolicy::Preferred);
  QApplication::processEvents();
  rviz_render_panel_->getRenderWindow()->initialize();

  // Initialize rviz_manager_ if not already done
  rviz_manager_ = std::make_unique<rviz_common::VisualizationManager>(rviz_render_panel_.get(), node_abstraction_, this,
                                                                      node_->get_clock());
  rviz_render_panel_->initialize(rviz_manager_.get());
  rviz_manager_->initialize();
  rviz_manager_->startUpdate();
  rviz_common::ToolManager* tm = rviz_manager_->getToolManager();
  tm->addTool("rviz_default_plugins/MoveCamera");

  // Setup robot model display
  setupRobotModelDisplay();

  updateFixedFrame();

  QVBoxLayout* layout = new QVBoxLayout(this);
  layout->addWidget(rviz_render_panel_.get());

  rviz_common::ViewController* view = rviz_manager_->getViewManager()->getCurrent();
  view->subProp("Distance")->setValue(2.0f);

  // Simple controls
  QHBoxLayout* controls = new QHBoxLayout();
  QCheckBox* visual_check = new QCheckBox("Visual");
  visual_check->setChecked(true);
  QCheckBox* collision_check = new QCheckBox("Collision");
  collision_check->setChecked(false);
  
  controls->addWidget(visual_check);
  controls->addWidget(collision_check);
  layout->addLayout(controls);
  
  // Connect controls
  connect(visual_check, &QCheckBox::toggled, [this](bool checked) {
    if (robot_model_display_) {
      robot_model_display_->subProp("Visual Enabled")->setValue(checked);
    }
  });
  
  connect(collision_check, &QCheckBox::toggled, [this](bool checked) {
    if (robot_model_display_) {
      robot_model_display_->subProp("Collision Enabled")->setValue(checked);
    }
  });
}

RVizPanel::~RVizPanel()
{
  rviz_manager_.reset();
  rviz_render_panel_.reset();
}

void RVizPanel::setupRobotModelDisplay()
{
  // Create RViz's native robot model display (NO MoveIt!)
  robot_model_display_ = new rviz_default_plugins::displays::RobotModelDisplay();
  robot_model_display_->setName("Robot Model");
  
  // Add to manager (manager takes ownership)
  rviz_manager_->addDisplay(robot_model_display_, true);
  
  // Configure display to use robot_description topic
  robot_model_display_->subProp("Robot Description")->setValue("robot_description");
  robot_model_display_->subProp("Visual Enabled")->setValue(true);
  robot_model_display_->subProp("Collision Enabled")->setValue(false);
  robot_model_display_->show();
}

bool RVizPanel::loadRobotFromURDF(const std::filesystem::path& urdf_path, 
                                 const std::string& xacro_args)
{
  try {
    std::string urdf_content;
    
    // Handle xacro files (if needed)
    if (urdf_path.extension() == ".xacro") {
      if (!processXacroFile(urdf_path, xacro_args, urdf_content)) {
        RCLCPP_ERROR(node_->get_logger(), "Failed to process xacro file: %s", urdf_path.c_str());
        return false;
      }
    } else {
      // Read URDF file directly
      std::ifstream file(urdf_path);
      if (!file.is_open()) {
        RCLCPP_ERROR(node_->get_logger(), "Failed to open URDF file: %s", urdf_path.c_str());
        return false;
      }
      
      urdf_content = std::string((std::istreambuf_iterator<char>(file)),
                                std::istreambuf_iterator<char>());
    }
    
    // Parse URDF (using urdf package directly, no MoveIt)
    robot_config_->urdf_model = urdf::parseURDF(urdf_content);
    if (!robot_config_->urdf_model) {
      RCLCPP_ERROR(node_->get_logger(), "Failed to parse URDF content");
      return false;
    }
    
    // Store configuration
    robot_config_->urdf_path = urdf_path;
    robot_config_->xacro_args = xacro_args;
    robot_config_->robot_name = robot_config_->urdf_model->getName();
    robot_config_->is_loaded = true;
    
    // Publish robot description for RViz
    publishRobotDescription();
    
    RCLCPP_INFO(node_->get_logger(), "Successfully loaded robot: %s", 
                robot_config_->robot_name.c_str());
    
    return true;
    
  } catch (const std::exception& e) {
    RCLCPP_ERROR(node_->get_logger(), "Exception loading URDF: %s", e.what());
    return false;
  }
}


void RVizPanel::highlightLinkEvent(const std::string& link_name, const QColor& color)
{
  moveit::core::RobotModelPtr rm = getRobotModel();
  if (!rm)
    return;
  const moveit::core::LinkModel* lm = rm->getLinkModel(link_name);
  if (!lm->getShapes().empty())  // skip links with no geometry
    robot_state_display_->setLinkColor(link_name, color);
}

void RVizPanel::highlightGroupEvent(const std::string& group_name)
{
  moveit::core::RobotModelPtr rm = getRobotModel();
  if (!rm)
    return;
  // Highlight the selected planning group by looping through the links
  if (!rm->hasJointModelGroup(group_name))
    return;

  const moveit::core::JointModelGroup* joint_model_group = rm->getJointModelGroup(group_name);
  if (joint_model_group)
  {
    const std::vector<const moveit::core::LinkModel*>& link_models = joint_model_group->getLinkModels();
    // Iterate through the links
    for (std::vector<const moveit::core::LinkModel*>::const_iterator link_it = link_models.begin();
         link_it < link_models.end(); ++link_it)
      highlightLink((*link_it)->getName(), QColor(255, 0, 0));
  }
}

void RVizPanel::unhighlightAllEvent()
{
  moveit::core::RobotModelPtr rm = getRobotModel();
  if (!rm)
    return;
  // Get the names of the all links robot
  const std::vector<std::string>& links = rm->getLinkModelNamesWithCollisionGeometry();

  // Quit if no links found
  if (links.empty())
  {
    return;
  }

  // check if rviz is ready
  if (!rviz_manager_ || !robot_state_display_)
  {
    return;
  }

  // Iterate through the links
  for (std::vector<std::string>::const_iterator link_it = links.begin(); link_it < links.end(); ++link_it)
  {
    if ((*link_it).empty())
      continue;

    robot_state_display_->unsetLinkColor(*link_it);
  }
}

}  // namespace robot_description::setup_framework
